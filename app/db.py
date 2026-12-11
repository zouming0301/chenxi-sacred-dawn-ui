"""SQLite persistence layer for storefront catalog, orders, vouchers, and redeem logs."""
import base64
from contextlib import contextmanager
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import sqlite3
import tempfile
import threading
import time
from typing import Any

from app.provider import SAMPLE_CATALOG_SKUS as DEFAULT_SEED_SKUS

DEFAULT_FEATURED_SKU_IDS = frozenset({1, 27, 105})
_CACHE_TTL_SECONDS = 5.0
_EXPIRE_SWEEP_INTERVAL = 60.0
DEFAULT_UNPAID_EXPIRY_SECONDS = 86_400

DEFAULT_SETTINGS = {
    "site_title": "ChenXi · Sacred Dawn",
    "site_notice": "支持自助选购与凭证即时核验演示。提交待处理单据后可于后台确认流转，或直接使用快捷凭证秒级完成。",
    "payment_instructions": "请保留单据编号与安全查询码，按页面指引完成确认后由控制台核销；若持有快捷凭证，提交时填入即可自动流转。",
    "support_contact": "示例联系方式（可在控制台设置中自定义）",
}


def hash_password(password: str, salt: str | None = None) -> str:
    salt_hex = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_hex.encode("utf-8"), 120_000).hex()
    return f"{salt_hex}${digest}"


def verify_password(password: str, stored: str) -> bool:
    if "$" not in stored:
        return False
    salt_hex, expected_digest = stored.split("$", 1)
    actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_hex.encode("utf-8"), 120_000).hex()
    return hmac.compare_digest(actual, expected_digest)


def mask_card(card: str) -> str:
    clean = card.strip()
    if len(clean) <= 6:
        return clean[:1] + "****" + clean[-1:]
    return clean[:4] + "****" + clean[-4:]


def hash_card(card: str) -> str:
    return hashlib.sha256(card.strip().encode("utf-8")).hexdigest()


def _keystream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    blocks = bytearray()
    counter = 0
    while len(blocks) < length:
        blocks.extend(hmac.new(enc_key, nonce + counter.to_bytes(4, "big"), hashlib.sha256).digest())
        counter += 1
    return bytes(blocks[:length])


def _seal_json(data_secret: str, payload: dict | None) -> str | None:
    if payload is None:
        return None
    raw_text = json.dumps(payload, ensure_ascii=False)
    if not data_secret:
        return raw_text
    master = data_secret.encode("utf-8")
    enc_key = hmac.new(master, b"store-db-enc-v1", hashlib.sha256).digest()
    mac_key = hmac.new(master, b"store-db-mac-v1", hashlib.sha256).digest()
    nonce = secrets.token_bytes(16)
    plaintext = raw_text.encode("utf-8")
    stream = _keystream(enc_key, nonce, len(plaintext))
    ciphertext = bytes(a ^ b for a, b in zip(plaintext, stream))
    tag = hmac.new(mac_key, b"v1|" + nonce + ciphertext, hashlib.sha256).hexdigest()
    cipher_b64 = base64.urlsafe_b64encode(ciphertext).decode("ascii")
    return f"enc:v1:{nonce.hex()}:{cipher_b64}:{tag}"


def _unseal_json(data_secret: str, stored: str | None) -> dict | None:
    if not stored:
        return None
    if not stored.startswith("enc:v1:"):
        return json.loads(stored)
    if not data_secret:
        return None
    try:
        _, _, nonce_hex, cipher_b64, tag = stored.split(":", 4)
        nonce = bytes.fromhex(nonce_hex)
        ciphertext = base64.urlsafe_b64decode(cipher_b64.encode("ascii"))
    except (ValueError, TypeError):
        return None
    master = data_secret.encode("utf-8")
    mac_key = hmac.new(master, b"store-db-mac-v1", hashlib.sha256).digest()
    expected_tag = hmac.new(mac_key, b"v1|" + nonce + ciphertext, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(tag, expected_tag):
        return None
    enc_key = hmac.new(master, b"store-db-enc-v1", hashlib.sha256).digest()
    stream = _keystream(enc_key, nonce, len(ciphertext))
    plaintext = bytes(a ^ b for a, b in zip(ciphertext, stream))
    return json.loads(plaintext.decode("utf-8"))


class StoreDB:
    def __init__(
        self,
        db_path: Path,
        default_site_title: str = DEFAULT_SETTINGS["site_title"],
        *,
        data_secret: str = "",
    ):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._data_secret = data_secret
        self._lock = threading.RLock()
        self._local = threading.local()
        self._open_conns: list[sqlite3.Connection] = []
        self._conn_epoch = 0
        self._cache: dict[str, tuple[float, Any]] = {}
        self._last_expire_sweep = 0.0
        self._init_schema(default_site_title)

    def _get_thread_conn(self) -> sqlite3.Connection:
        conn = getattr(self._local, "conn", None)
        epoch = getattr(self._local, "epoch", -1)
        if conn is not None and epoch == self._conn_epoch:
            return conn
        new_conn = sqlite3.connect(self.db_path, timeout=30, check_same_thread=False)
        new_conn.row_factory = sqlite3.Row
        new_conn.execute("PRAGMA foreign_keys=ON;")
        new_conn.execute("PRAGMA busy_timeout=15000;")
        with self._lock:
            self._open_conns.append(new_conn)
            cur_epoch = self._conn_epoch
        self._local.conn = new_conn
        self._local.epoch = cur_epoch
        return new_conn

    def close(self) -> None:
        """Close all pooled thread-local SQLite connections cleanly."""
        with self._lock:
            self._conn_epoch += 1
            conns = list(self._open_conns)
            self._open_conns.clear()
            self._cache.clear()
        for c in conns:
            try:
                c.close()
            except Exception:
                pass
        self._local.__dict__.clear()

    @contextmanager
    def _read_conn(self):
        yield self._get_thread_conn()

    @contextmanager
    def _conn(self):
        with self._lock:
            conn = self._get_thread_conn()
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise

    def _cache_get(self, key: str) -> Any | None:
        entry = self._cache.get(key)
        if not entry:
            return None
        expires_at, val = entry
        if time.monotonic() >= expires_at:
            self._cache.pop(key, None)
            return None
        return val

    def _cache_set(self, key: str, val: Any) -> None:
        self._cache[key] = (time.monotonic() + _CACHE_TTL_SECONDS, val)

    def _invalidate_cache(self) -> None:
        self._cache.clear()

    def _init_schema(self, default_site_title: str) -> None:
        with self._conn() as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS skus (
                    sku_id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL,
                    category TEXT NOT NULL,
                    retail_price_cny REAL NOT NULL,
                    cost_price_cny REAL NOT NULL,
                    upstream_available INTEGER NOT NULL DEFAULT 1,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    featured INTEGER NOT NULL DEFAULT 0,
                    pricing_revision INTEGER,
                    description TEXT NOT NULL DEFAULT '',
                    sort_order INTEGER NOT NULL DEFAULT 100,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS vouchers (
                    code TEXT PRIMARY KEY,
                    sku_id INTEGER,
                    note TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'unused',
                    used_by_order_id TEXT,
                    created_at INTEGER NOT NULL,
                    used_at INTEGER
                );

                CREATE TABLE IF NOT EXISTS orders (
                    external_order_id TEXT PRIMARY KEY,
                    query_code TEXT NOT NULL,
                    system_order_id TEXT,
                    sku_id INTEGER NOT NULL,
                    sku_name TEXT NOT NULL,
                    customer_ref TEXT,
                    sell_price_cny REAL NOT NULL,
                    cost_price_cny REAL,
                    amount_u_micro INTEGER,
                    payment_method TEXT NOT NULL,
                    voucher_code TEXT,
                    payment_status TEXT NOT NULL,
                    fulfillment_status TEXT NOT NULL,
                    upstream_status TEXT,
                    upstream_payload_json TEXT,
                    error_message TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    paid_at INTEGER,
                    delivered_at INTEGER
                );

                CREATE TABLE IF NOT EXISTS redeem_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    card_masked TEXT NOT NULL,
                    card_hash TEXT NOT NULL,
                    token TEXT,
                    status TEXT NOT NULL,
                    detail_json TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS login_attempts (
                    key TEXT PRIMARY KEY,
                    failures INTEGER NOT NULL DEFAULT 0,
                    first_failure_at INTEGER NOT NULL,
                    locked_until INTEGER NOT NULL DEFAULT 0
                );

                CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(fulfillment_status, payment_status);
                CREATE INDEX IF NOT EXISTS idx_vouchers_status ON vouchers(status, created_at DESC);
                """
            )

            sku_cols = {r["name"] for r in conn.execute("PRAGMA table_info(skus)").fetchall()}
            if "featured" not in sku_cols:
                conn.execute("ALTER TABLE skus ADD COLUMN featured INTEGER NOT NULL DEFAULT 0")
                placeholders = ",".join("?" for _ in DEFAULT_FEATURED_SKU_IDS)
                conn.execute(
                    f"UPDATE skus SET featured = 1 WHERE sku_id IN ({placeholders})",
                    tuple(DEFAULT_FEATURED_SKU_IDS),
                )

            now = int(time.time())
            defaults = {**DEFAULT_SETTINGS, "site_title": default_site_title, "admin_session_version": "1"}
            for k, v in defaults.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                    (k, v),
                )

            existing_skus = conn.execute("SELECT COUNT(*) AS cnt FROM skus").fetchone()["cnt"]
            if existing_skus == 0:
                for idx, (sku_id, name, category, retail, cost) in enumerate(DEFAULT_SEED_SKUS, start=1):
                    is_feat = 1 if sku_id in DEFAULT_FEATURED_SKU_IDS else 0
                    conn.execute(
                        """
                        INSERT INTO skus(sku_id, name, category, retail_price_cny, cost_price_cny, featured, sort_order, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (sku_id, name, category, retail, cost, is_feat, idx, now),
                    )

    # --- Settings & Admin Auth ---

    def get_settings(self) -> dict[str, str]:
        cached = self._cache_get("settings")
        if cached is not None:
            return dict(cached)
        with self._read_conn() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            result = {r["key"]: r["value"] for r in rows}
        self._cache_set("settings", result)
        return dict(result)

    def get_public_settings(self) -> dict[str, str]:
        all_settings = self.get_settings()
        return {
            k: all_settings.get(k, DEFAULT_SETTINGS.get(k, ""))
            for k in ("site_title", "site_notice", "payment_instructions", "support_contact")
        }

    def update_settings(self, updates: dict[str, str]) -> dict[str, str]:
        allowed = {"site_title", "site_notice", "payment_instructions", "support_contact"}
        with self._conn() as conn:
            for k, v in updates.items():
                if k in allowed:
                    conn.execute(
                        "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (k, str(v).strip()),
                    )
        self._invalidate_cache()
        return self.get_public_settings()

    def is_admin_configured(self, env_password: str = "") -> bool:
        if env_password:
            return True
        settings = self.get_settings()
        return bool(settings.get("admin_password_hash"))

    @staticmethod
    def _bump_admin_session_version_conn(conn: sqlite3.Connection) -> int:
        row = conn.execute("SELECT value FROM settings WHERE key = 'admin_session_version'").fetchone()
        try:
            current = int(row["value"]) if row else 1
        except (TypeError, ValueError):
            current = 1
        new_version = current + 1
        conn.execute(
            "INSERT INTO settings(key, value) VALUES ('admin_session_version', ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (str(new_version),),
        )
        return new_version

    def get_admin_session_version(self) -> int:
        raw = self.get_settings().get("admin_session_version", "1")
        try:
            return max(1, int(raw))
        except (TypeError, ValueError):
            return 1

    def bump_admin_session_version(self) -> int:
        """Increment admin session version so all previously issued cookies expire immediately."""
        with self._conn() as conn:
            ver = self._bump_admin_session_version_conn(conn)
        self._invalidate_cache()
        return ver

    def set_admin_password(self, password: str) -> None:
        hashed = hash_password(password)
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO settings(key, value) VALUES ('admin_password_hash', ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (hashed,),
            )
            self._bump_admin_session_version_conn(conn)
        self._invalidate_cache()

    def verify_admin_password(self, password: str, env_password: str = "") -> bool:
        if env_password:
            return hmac.compare_digest(password, env_password)
        stored = self.get_settings().get("admin_password_hash", "")
        if not stored:
            return False
        return verify_password(password, stored)

    def check_login_lockout(self, key: str) -> int:
        """Return remaining lockout seconds for key (0 if not locked)."""
        now = int(time.time())
        with self._conn() as conn:
            row = conn.execute("SELECT locked_until FROM login_attempts WHERE key = ?", (key,)).fetchone()
            if not row:
                return 0
            locked_until = int(row["locked_until"] or 0)
            if locked_until > now:
                return locked_until - now
            if locked_until > 0:
                conn.execute("DELETE FROM login_attempts WHERE key = ?", (key,))
            return 0

    def record_login_failure(
        self,
        key: str,
        *,
        max_failures: int = 5,
        window_seconds: int = 900,
        lockout_seconds: int = 900,
    ) -> int:
        """Record a failed login attempt and return lockout seconds remaining if triggered."""
        now = int(time.time())
        with self._conn() as conn:
            row = conn.execute(
                "SELECT failures, first_failure_at, locked_until FROM login_attempts WHERE key = ?",
                (key,),
            ).fetchone()
            if row and int(row["locked_until"] or 0) > now:
                return int(row["locked_until"]) - now

            if not row or (now - int(row["first_failure_at"])) > window_seconds:
                failures = 1
                first_failure_at = now
            else:
                failures = int(row["failures"]) + 1
                first_failure_at = int(row["first_failure_at"])

            locked_until = now + lockout_seconds if failures >= max_failures else 0
            conn.execute(
                """
                INSERT INTO login_attempts(key, failures, first_failure_at, locked_until)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    failures = excluded.failures,
                    first_failure_at = excluded.first_failure_at,
                    locked_until = excluded.locked_until
                """,
                (key, failures, first_failure_at, locked_until),
            )
            return (locked_until - now) if locked_until > now else 0

    def clear_login_failures(self, key: str) -> None:
        with self._conn() as conn:
            conn.execute("DELETE FROM login_attempts WHERE key = ?", (key,))

    # --- SKUs ---

    def list_skus(self, *, only_enabled: bool = False) -> list[dict]:
        cache_key = "skus_enabled" if only_enabled else "skus_all"
        cached = self._cache_get(cache_key)
        if cached is not None:
            return [dict(item) for item in cached]
        query = "SELECT * FROM skus"
        if only_enabled:
            query += " WHERE enabled = 1 AND upstream_available = 1"
        query += " ORDER BY featured DESC, sort_order ASC, sku_id ASC"
        with self._read_conn() as conn:
            rows = conn.execute(query).fetchall()
            result = [dict(r) for r in rows]
        self._cache_set(cache_key, result)
        return [dict(item) for item in result]

    def get_sku(self, sku_id: int) -> dict | None:
        with self._read_conn() as conn:
            row = conn.execute("SELECT * FROM skus WHERE sku_id = ?", (sku_id,)).fetchone()
            return dict(row) if row else None

    def update_sku(
        self,
        sku_id: int,
        *,
        retail_price_cny: float | None = None,
        enabled: bool | None = None,
        featured: bool | None = None,
        description: str | None = None,
        sort_order: int | None = None,
    ) -> dict | None:
        now = int(time.time())
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM skus WHERE sku_id = ?", (sku_id,)).fetchone()
            if not row:
                return None
            new_price = float(retail_price_cny) if retail_price_cny is not None else row["retail_price_cny"]
            new_enabled = (1 if enabled else 0) if enabled is not None else row["enabled"]
            new_featured = (1 if featured else 0) if featured is not None else row["featured"]
            new_desc = str(description) if description is not None else row["description"]
            new_sort = int(sort_order) if sort_order is not None else row["sort_order"]
            conn.execute(
                """
                UPDATE skus
                SET retail_price_cny = ?, enabled = ?, featured = ?, description = ?, sort_order = ?, updated_at = ?
                WHERE sku_id = ?
                """,
                (new_price, new_enabled, new_featured, new_desc, new_sort, now, sku_id),
            )
            updated = conn.execute("SELECT * FROM skus WHERE sku_id = ?", (sku_id,)).fetchone()
            out = dict(updated)
        self._invalidate_cache()
        return out

    def sync_upstream_catalog(self, items: list[dict]) -> int:
        now = int(time.time())
        seen_ids = set()
        with self._conn() as conn:
            for item in items:
                if not isinstance(item, dict) or item.get("sku_id") is None:
                    continue
                sku_id = int(item["sku_id"])
                seen_ids.add(sku_id)
                name = str(item.get("name") or f"SKU #{sku_id}")
                category = str(item.get("category") or "other")
                cost_price = float(item.get("expected_unit_price") if item.get("expected_unit_price") is not None else (item.get("unit_price_cny") or 0.0))
                available = 1 if item.get("available", True) else 0
                revision = item.get("pricing_revision")
                existing = conn.execute("SELECT * FROM skus WHERE sku_id = ?", (sku_id,)).fetchone()
                if existing:
                    conn.execute(
                        """
                        UPDATE skus
                        SET name = ?, category = ?, cost_price_cny = ?, upstream_available = ?, pricing_revision = ?, updated_at = ?
                        WHERE sku_id = ?
                        """,
                        (name, category, cost_price, available, revision, now, sku_id),
                    )
                else:
                    default_retail = round(cost_price * 1.15, 2) if cost_price > 0 else 0.0
                    conn.execute(
                        """
                        INSERT INTO skus(sku_id, name, category, retail_price_cny, cost_price_cny, upstream_available, enabled, pricing_revision, sort_order, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, 1, ?, 999, ?)
                        """,
                        (sku_id, name, category, default_retail, cost_price, available, revision, now),
                    )
            if seen_ids:
                placeholders = ",".join("?" for _ in seen_ids)
                conn.execute(
                    f"UPDATE skus SET upstream_available = 0, updated_at = ? WHERE sku_id NOT IN ({placeholders})",
                    (now, *seen_ids),
                )
        self._invalidate_cache()
        return len(seen_ids)

    # --- Vouchers ---

    def create_vouchers(self, count: int, sku_id: int | None = None, note: str = "") -> list[dict]:
        now = int(time.time())
        created = []
        with self._conn() as conn:
            for _ in range(count):
                code = "CXV-" + secrets.token_hex(6).upper()
                conn.execute(
                    "INSERT INTO vouchers(code, sku_id, note, status, created_at) VALUES (?, ?, ?, 'unused', ?)",
                    (code, sku_id, note, now),
                )
                created.append({"code": code, "sku_id": sku_id, "note": note, "status": "unused", "created_at": now})
        return created

    def list_vouchers(self, limit: int = 100) -> list[dict]:
        with self._read_conn() as conn:
            rows = conn.execute(
                "SELECT * FROM vouchers ORDER BY created_at DESC, rowid DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

    def revoke_voucher(self, code: str) -> str:
        """Revoke an unused voucher; returns 'revoked', 'not_found', 'already_used', or 'already_revoked'."""
        clean = code.strip().upper()
        with self._conn() as conn:
            row = conn.execute("SELECT status FROM vouchers WHERE code = ?", (clean,)).fetchone()
            if not row:
                return "not_found"
            if row["status"] == "used":
                return "already_used"
            if row["status"] == "revoked":
                return "already_revoked"
            conn.execute("UPDATE vouchers SET status = 'revoked' WHERE code = ? AND status = 'unused'", (clean,))
            return "revoked"

    def reserve_voucher_for_order(self, code: str, sku_id: int, external_order_id: str) -> dict | None:
        now = int(time.time())
        clean = code.strip().upper()
        with self._conn() as conn:
            row = conn.execute("SELECT * FROM vouchers WHERE code = ?", (clean,)).fetchone()
            if not row or row["status"] != "unused":
                return None
            if row["sku_id"] is not None and int(row["sku_id"]) != int(sku_id):
                return None
            cursor = conn.execute(
                "UPDATE vouchers SET status = 'used', used_by_order_id = ?, used_at = ? WHERE code = ? AND status = 'unused'",
                (external_order_id, now, clean),
            )
            if cursor.rowcount != 1:
                return None
            updated = conn.execute("SELECT * FROM vouchers WHERE code = ?", (clean,)).fetchone()
            return dict(updated)

    def release_voucher(self, code: str) -> None:
        clean = code.strip().upper()
        with self._conn() as conn:
            conn.execute(
                "UPDATE vouchers SET status = 'unused', used_by_order_id = NULL, used_at = NULL WHERE code = ?",
                (clean,),
            )

    # --- Orders ---

    def create_local_order(self, order_data: dict) -> dict:
        now = int(time.time())
        with self._conn() as conn:
            conn.execute(
                """
                INSERT INTO orders(
                    external_order_id, query_code, system_order_id, sku_id, sku_name,
                    customer_ref, sell_price_cny, cost_price_cny, amount_u_micro,
                    payment_method, voucher_code, payment_status, fulfillment_status,
                    upstream_status, upstream_payload_json, error_message,
                    created_at, updated_at, paid_at, delivered_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    order_data["external_order_id"],
                    order_data["query_code"],
                    order_data.get("system_order_id"),
                    order_data["sku_id"],
                    order_data["sku_name"],
                    order_data.get("customer_ref"),
                    order_data["sell_price_cny"],
                    order_data.get("cost_price_cny"),
                    order_data.get("amount_u_micro"),
                    order_data["payment_method"],
                    order_data.get("voucher_code"),
                    order_data["payment_status"],
                    order_data["fulfillment_status"],
                    order_data.get("upstream_status"),
                    _seal_json(self._data_secret, order_data.get("upstream_payload")),
                    order_data.get("error_message"),
                    now,
                    now,
                    order_data.get("paid_at"),
                    order_data.get("delivered_at"),
                ),
            )
            row = conn.execute(
                "SELECT * FROM orders WHERE external_order_id = ?",
                (order_data["external_order_id"],),
            ).fetchone()
            return self._row_to_order(row)

    def update_local_order(self, external_order_id: str, **fields) -> dict | None:
        now = int(time.time())
        allowed = {
            "system_order_id",
            "cost_price_cny",
            "amount_u_micro",
            "payment_status",
            "fulfillment_status",
            "upstream_status",
            "error_message",
            "paid_at",
            "delivered_at",
        }
        assignments = ["updated_at = ?"]
        params: list = [now]
        if "upstream_payload" in fields:
            assignments.append("upstream_payload_json = ?")
            params.append(_seal_json(self._data_secret, fields["upstream_payload"]))
        for k, v in fields.items():
            if k in allowed:
                assignments.append(f"{k} = ?")
                params.append(v)
        params.append(external_order_id)
        with self._conn() as conn:
            conn.execute(
                f"UPDATE orders SET {', '.join(assignments)} WHERE external_order_id = ?",
                params,
            )
            row = conn.execute(
                "SELECT * FROM orders WHERE external_order_id = ?",
                (external_order_id,),
            ).fetchone()
            return self._row_to_order(row) if row else None

    def expire_stale_unpaid_orders(self, max_age_seconds: int = DEFAULT_UNPAID_EXPIRY_SECONDS) -> int:
        """Archive unpaid awaiting_payment orders older than max_age_seconds as 'expired'."""
        now = int(time.time())
        cutoff = now - max(60, int(max_age_seconds))
        with self._conn() as conn:
            cur = conn.execute(
                """
                UPDATE orders
                SET fulfillment_status = 'expired', updated_at = ?
                WHERE payment_status = 'unpaid'
                  AND fulfillment_status = 'awaiting_payment'
                  AND created_at <= ?
                """,
                (now, cutoff),
            )
            return cur.rowcount

    def _maybe_sweep_expired_orders(self) -> None:
        now_mono = time.monotonic()
        if now_mono - self._last_expire_sweep < _EXPIRE_SWEEP_INTERVAL:
            return
        self._last_expire_sweep = now_mono
        self.expire_stale_unpaid_orders()

    def get_order(self, external_order_id: str) -> dict | None:
        with self._read_conn() as conn:
            row = conn.execute(
                "SELECT * FROM orders WHERE external_order_id = ?",
                (external_order_id,),
            ).fetchone()
            return self._row_to_order(row) if row else None

    def list_orders(self, limit: int = 100) -> list[dict]:
        self._maybe_sweep_expired_orders()
        with self._read_conn() as conn:
            rows = conn.execute(
                "SELECT * FROM orders ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [self._row_to_order(r) for r in rows]

    def get_stats(self) -> dict:
        self._maybe_sweep_expired_orders()
        with self._read_conn() as conn:
            total = conn.execute("SELECT COUNT(*) AS c FROM orders").fetchone()["c"]
            delivered = conn.execute("SELECT COUNT(*) AS c FROM orders WHERE fulfillment_status = 'delivered'").fetchone()["c"]
            awaiting = conn.execute("SELECT COUNT(*) AS c FROM orders WHERE fulfillment_status = 'awaiting_payment'").fetchone()["c"]
            redeems = conn.execute("SELECT COUNT(*) AS c FROM redeem_logs").fetchone()["c"]
            unused_vouchers = conn.execute("SELECT COUNT(*) AS c FROM vouchers WHERE status = 'unused'").fetchone()["c"]
            return {
                "total_orders": total,
                "delivered_orders": delivered,
                "awaiting_payment_orders": awaiting,
                "total_redeems": redeems,
                "unused_vouchers": unused_vouchers,
            }

    def export_backup_bytes(self) -> bytes:
        """Create a consistent online SQLite snapshot backup and return its bytes."""
        fd, tmp_name = tempfile.mkstemp(suffix=".db", prefix="store_backup_")
        import os
        os.close(fd)
        tmp_path = Path(tmp_name)
        try:
            with self._lock:
                src = self._get_thread_conn()
                dest = sqlite3.connect(tmp_path)
                try:
                    src.backup(dest)
                finally:
                    dest.close()
            return tmp_path.read_bytes()
        finally:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass

    def _row_to_order(self, row: sqlite3.Row) -> dict:
        data = dict(row)
        raw_payload = data.pop("upstream_payload_json", None)
        data["upstream_payload"] = _unseal_json(self._data_secret, raw_payload)
        return data

    # --- Redeem logs ---

    def create_redeem_log(self, card: str, status: str, token: str | None = None, detail: dict | None = None) -> dict:
        now = int(time.time())
        with self._conn() as conn:
            cur = conn.execute(
                """
                INSERT INTO redeem_logs(card_masked, card_hash, token, status, detail_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    mask_card(card),
                    hash_card(card),
                    token,
                    status,
                    _seal_json(self._data_secret, detail),
                    now,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM redeem_logs WHERE id = ?", (cur.lastrowid,)).fetchone()
            return self._row_to_redeem_log(row)

    def update_redeem_log_by_token(self, token: str, status: str, detail: dict | None = None) -> dict | None:
        now = int(time.time())
        with self._conn() as conn:
            conn.execute(
                """
                UPDATE redeem_logs
                SET status = ?, detail_json = ?, updated_at = ?
                WHERE id = (SELECT id FROM redeem_logs WHERE token = ? ORDER BY id DESC LIMIT 1)
                """,
                (
                    status,
                    _seal_json(self._data_secret, detail),
                    now,
                    token,
                ),
            )
            row = conn.execute(
                "SELECT * FROM redeem_logs WHERE token = ? ORDER BY id DESC LIMIT 1",
                (token,),
            ).fetchone()
            return self._row_to_redeem_log(row) if row else None

    def list_redeem_logs(self, limit: int = 100) -> list[dict]:
        with self._read_conn() as conn:
            rows = conn.execute(
                "SELECT * FROM redeem_logs ORDER BY created_at DESC, id DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [self._row_to_redeem_log(r) for r in rows]

    def _row_to_redeem_log(self, row: sqlite3.Row) -> dict:
        data = dict(row)
        raw_detail = data.pop("detail_json", None)
        data["detail"] = _unseal_json(self._data_secret, raw_detail)
        return data
