"""FastAPI entrypoint for the two-in-one storefront & card redemption center."""
import atexit
from collections import defaultdict, deque
from datetime import datetime, timezone
import hashlib
import hmac
import json
from pathlib import Path
import time
from typing import Any
from urllib.parse import urlparse

from fastapi import Depends, FastAPI, Query, Request, Response
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.config import BASE_DIR, AppConfig, get_config
from app.db import StoreDB
from app.service import ServiceError, StoreService

STATIC_DIR = BASE_DIR / "static"
SESSION_COOKIE_NAME = "cx_admin_session"
SESSION_TTL_SECONDS = 86_400
CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "font-src 'self' data:; "
    "img-src 'self' data:; "
    "connect-src 'self'; "
    "frame-ancestors 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)


class SlidingWindowLimiter:
    """Bounded in-memory per-IP sliding-window rate limiter with automatic expiry cleanup."""

    def __init__(self, max_requests: int = 30, window_seconds: int = 60, max_keys: int = 4096):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self.max_keys = max(64, max_keys)
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._ops = 0

    def _prune(self, cutoff: float) -> None:
        stale_keys = []
        for k, q in self._hits.items():
            while q and q[0] <= cutoff:
                q.popleft()
            if not q:
                stale_keys.append(k)
        for k in stale_keys:
            self._hits.pop(k, None)
        while len(self._hits) > self.max_keys:
            oldest_key = next(iter(self._hits))
            self._hits.pop(oldest_key, None)

    def check(self, key: str) -> None:
        if self.max_requests <= 0:
            return
        now = time.monotonic()
        cutoff = now - self.window_seconds
        self._ops += 1
        if self._ops >= 256 or len(self._hits) > self.max_keys:
            self._ops = 0
            self._prune(cutoff)

        bucket = self._hits[key]
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        if len(bucket) >= self.max_requests:
            raise ServiceError(429, "RATE_LIMITED", "请求过于频繁，请稍后再试")
        bucket.append(now)


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _is_https_request(request: Request) -> bool:
    """Detect HTTPS either directly or behind reverse-proxy headers."""
    proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    if proto:
        return proto == "https"
    cf_visitor = request.headers.get("cf-visitor") or ""
    if '"scheme":"https"' in cf_visitor.replace(" ", "").lower():
        return True
    return request.url.scheme == "https"


def _sign_session(secret: str, issued_at: int, version: int = 1) -> str:
    payload = f"{issued_at}.{version}"
    sig = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}.{sig}"


def _verify_session(secret: str, token: str | None, expected_version: int = 1) -> bool:
    if not token or token.count(".") != 2:
        return False
    issued_str, version_str, sig = token.split(".", 2)
    try:
        issued_at = int(issued_str)
        token_version = int(version_str)
    except ValueError:
        return False
    if token_version != expected_version:
        return False
    if int(time.time()) - issued_at > SESSION_TTL_SECONDS or issued_at - int(time.time()) > 300:
        return False
    payload = f"{issued_str}.{version_str}"
    expected = hmac.new(secret.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)


def _verify_same_origin(request: Request) -> None:
    """Reject cross-site mutating requests when Origin/Referer mismatches Host."""
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return
    expected_host = (
        (request.headers.get("x-forwarded-host") or request.headers.get("host") or "")
        .split(",")[0]
        .strip()
        .lower()
    )
    if not expected_host:
        return
    origin = request.headers.get("origin")
    if origin is not None:
        if urlparse(origin).netloc.lower() != expected_host:
            raise ServiceError(403, "CSRF_ORIGIN_MISMATCH", "非法跨站请求来源")
        return
    referer = request.headers.get("referer")
    if referer is not None and urlparse(referer).netloc.lower() != expected_host:
        raise ServiceError(403, "CSRF_ORIGIN_MISMATCH", "非法跨站请求来源")


# --- Request Schemas ---


class CreateOrderBody(BaseModel):
    sku_id: int = Field(..., ge=1)
    customer_ref: str | None = Field(default=None, max_length=128)
    voucher_code: str | None = Field(default=None, max_length=64)


class RedeemCardBody(BaseModel):
    card: str = Field(..., min_length=1, max_length=512)
    extra: dict[str, Any] | None = None


class RedeemTokenBody(BaseModel):
    token: str = Field(..., min_length=1, max_length=512)


class RedeemActionBody(BaseModel):
    op: str = Field(..., min_length=1, max_length=64)
    payload: dict[str, Any]


class AdminPasswordBody(BaseModel):
    password: str = Field(..., min_length=6, max_length=128)


class AdminLoginBody(BaseModel):
    password: str = Field(..., min_length=1, max_length=128)


class UpdateSkuBody(BaseModel):
    retail_price_cny: float | None = Field(default=None, ge=0)
    enabled: bool | None = None
    featured: bool | None = None
    description: str | None = Field(default=None, max_length=256)
    sort_order: int | None = None


class ConfirmOrderBody(BaseModel):
    max_unit_price: float | None = Field(default=None, ge=0)
    allow_price_increase: bool = False


class CreateVouchersBody(BaseModel):
    count: int = Field(default=1, ge=1, le=100)
    sku_id: int | None = Field(default=None, ge=1)
    note: str = Field(default="", max_length=128)


class UpdateSettingsBody(BaseModel):
    site_title: str | None = Field(default=None, min_length=1, max_length=80)
    site_notice: str | None = Field(default=None, max_length=500)
    payment_instructions: str | None = Field(default=None, max_length=500)
    support_contact: str | None = Field(default=None, max_length=200)


def create_app(
    *,
    config: AppConfig | None = None,
    db: StoreDB | None = None,
    service: StoreService | None = None,
    rate_limit_max: int = 30,
) -> FastAPI:
    cfg = config or get_config()
    if db is None:
        store_db = StoreDB(cfg.db_path, default_site_title=cfg.site_title, data_secret=cfg.session_secret)
        atexit.register(store_db.close)
    else:
        store_db = db
    svc = service or StoreService(cfg, store_db)
    limiter = SlidingWindowLimiter(max_requests=rate_limit_max, window_seconds=60)
    lookup_limiter = SlidingWindowLimiter(max_requests=max(10, rate_limit_max), window_seconds=60)
    refresh_limiter = SlidingWindowLimiter(max_requests=max(5, rate_limit_max // 3), window_seconds=60)

    app = FastAPI(
        title="ChenXi · Sacred Dawn API",
        version="1.0.0",
        docs_url="/docs" if cfg.demo_mode else None,
        redoc_url="/redoc" if cfg.demo_mode else None,
        openapi_url="/openapi.json" if cfg.demo_mode else None,
    )
    app.state.config = cfg
    app.state.db = store_db
    app.state.service = svc

    @app.middleware("http")
    async def apply_security_and_cache_headers(request: Request, call_next):
        path = request.url.path
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if not (cfg.demo_mode and path in ("/docs", "/redoc")):
            response.headers.setdefault("Content-Security-Policy", CSP_POLICY)

        if path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
            response.headers["Pragma"] = "no-cache"
        elif path in ("/", "/index.html"):
            response.headers["Cache-Control"] = "no-cache, must-revalidate"
        elif path in ("/favicon.ico", "/favicon.svg", "/apple-touch-icon.png", "/site.webmanifest"):
            response.headers.setdefault("Cache-Control", "public, max-age=86400")
        elif path.startswith("/static/"):
            response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        return response

    @app.exception_handler(ServiceError)
    async def handle_service_error(_request: Request, exc: ServiceError):
        return JSONResponse(
            status_code=exc.status_code,
            content={"ok": False, "error": exc.code, "message": exc.message, "detail": exc.detail},
        )

    def require_admin(request: Request) -> None:
        _verify_same_origin(request)
        token = request.cookies.get(SESSION_COOKIE_NAME)
        expected_version = store_db.get_admin_session_version()
        if not _verify_session(cfg.session_secret, token, expected_version):
            raise ServiceError(401, "ADMIN_UNAUTHORIZED", "请先登录管理员账号")

    def rate_limit_public(request: Request) -> None:
        limiter.check(_client_ip(request))

    # --- Public Endpoints ---

    def _build_bootstrap_payload(request: Request) -> dict[str, Any]:
        expected_version = store_db.get_admin_session_version()
        is_admin_logged_in = _verify_session(
            cfg.session_secret,
            request.cookies.get(SESSION_COOKIE_NAME),
            expected_version,
        )
        status_payload: dict[str, Any] = {
            "admin_configured": store_db.is_admin_configured(cfg.admin_password_env),
            "admin_logged_in": is_admin_logged_in,
        }
        if cfg.demo_mode:
            status_payload["demo_mode"] = True
        if is_admin_logged_in:
            status_payload["provider_mode"] = cfg.provider_mode
            status_payload["demo_mode"] = cfg.demo_mode
        return {
            "ok": True,
            "settings": store_db.get_public_settings(),
            "catalog": svc.list_public_catalog(),
            "status": status_payload,
        }

    @app.get("/api/health")
    def health():
        return {"ok": True}

    @app.get("/api/bootstrap")
    def bootstrap(request: Request):
        return _build_bootstrap_payload(request)

    @app.post("/api/shop/orders", dependencies=[Depends(rate_limit_public)])
    def create_order(body: CreateOrderBody):
        order = svc.create_shop_order(
            sku_id=body.sku_id,
            customer_ref=body.customer_ref,
            voucher_code=body.voucher_code,
        )
        return {"ok": True, "order": order}

    @app.get("/api/shop/orders/{external_order_id}")
    def lookup_order(
        external_order_id: str,
        request: Request,
        query_code: str = Query(..., min_length=4, max_length=32),
        refresh: bool = Query(default=False),
    ):
        ip = _client_ip(request)
        lookup_limiter.check(ip)
        if refresh:
            refresh_limiter.check(ip)
        order = svc.lookup_public_order(external_order_id, query_code, refresh=refresh)
        return {"ok": True, "order": order}

    # --- Public Redeem Endpoints ---

    @app.post("/api/redeem/precheck", dependencies=[Depends(rate_limit_public)])
    def redeem_precheck(body: RedeemCardBody):
        return svc.redeem_precheck(body.card, body.extra)

    @app.post("/api/redeem/submit", dependencies=[Depends(rate_limit_public)])
    def redeem_submit(body: RedeemCardBody):
        return svc.redeem_submit(body.card, body.extra)

    @app.post("/api/redeem/status")
    def redeem_status(body: RedeemTokenBody):
        return svc.redeem_status(body.token)

    @app.post("/api/redeem/card-status", dependencies=[Depends(rate_limit_public)])
    def redeem_card_status(body: RedeemCardBody):
        payload = {**(body.extra or {}), "card": body.card.strip()}
        return svc.redeem_card_status(payload)

    @app.post("/api/redeem/action", dependencies=[Depends(rate_limit_public)])
    def redeem_action(body: RedeemActionBody):
        return svc.redeem_action(body.op, body.payload)

    # --- Admin Endpoints ---

    def _set_admin_cookie(request: Request, response: Response) -> None:
        version = store_db.get_admin_session_version()
        cookie_val = _sign_session(cfg.session_secret, int(time.time()), version)
        response.set_cookie(
            SESSION_COOKIE_NAME,
            cookie_val,
            httponly=True,
            secure=_is_https_request(request),
            samesite="lax",
            max_age=SESSION_TTL_SECONDS,
        )

    @app.post("/api/admin/setup", dependencies=[Depends(rate_limit_public)])
    def admin_setup(body: AdminPasswordBody, request: Request, response: Response):
        _verify_same_origin(request)
        if store_db.is_admin_configured(cfg.admin_password_env):
            raise ServiceError(409, "ADMIN_ALREADY_CONFIGURED", "管理员密码已配置，请直接登录")
        store_db.set_admin_password(body.password)
        _set_admin_cookie(request, response)
        return {"ok": True}

    @app.post("/api/admin/login")
    def admin_login(body: AdminLoginBody, request: Request, response: Response):
        _verify_same_origin(request)
        if not store_db.is_admin_configured(cfg.admin_password_env):
            raise ServiceError(400, "ADMIN_NOT_CONFIGURED", "请先初始化设置管理员密码")
        ip = _client_ip(request)
        lock_rem = store_db.check_login_lockout(ip)
        if lock_rem > 0:
            raise ServiceError(429, "LOGIN_LOCKED", f"密码错误次数过多，请在 {lock_rem} 秒后重试")
        if not store_db.verify_admin_password(body.password, cfg.admin_password_env):
            new_lock = store_db.record_login_failure(ip)
            if new_lock > 0:
                raise ServiceError(429, "LOGIN_LOCKED", f"密码错误次数过多，已锁定 {new_lock} 秒")
            raise ServiceError(401, "INVALID_PASSWORD", "管理员密码错误")
        store_db.clear_login_failures(ip)
        _set_admin_cookie(request, response)
        return {"ok": True}

    @app.post("/api/admin/logout")
    def admin_logout(request: Request, response: Response):
        _verify_same_origin(request)
        store_db.bump_admin_session_version()
        response.delete_cookie(
            SESSION_COOKIE_NAME,
            httponly=True,
            secure=_is_https_request(request),
            samesite="lax",
        )
        return {"ok": True}

    @app.get("/api/admin/panel.js", dependencies=[Depends(require_admin)])
    def admin_panel_script():
        panel_path = BASE_DIR / "app" / "admin_panel.js"
        if not panel_path.is_file():
            raise ServiceError(404, "ADMIN_PANEL_MISSING", "管理端脚本不存在")
        return Response(
            content=panel_path.read_text(encoding="utf-8"),
            media_type="application/javascript; charset=utf-8",
            headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
        )

    @app.get("/api/admin/dashboard", dependencies=[Depends(require_admin)])
    def admin_dashboard():
        return {
            "ok": True,
            "stats": store_db.get_stats(),
            "wallet": svc.fetch_wallet_snapshot(),
            "skus": store_db.list_skus(only_enabled=False),
            "orders": store_db.list_orders(limit=100),
            "vouchers": store_db.list_vouchers(limit=100),
            "redeem_logs": store_db.list_redeem_logs(limit=60),
            "settings": store_db.get_public_settings(),
            "config_status": {
                "provider_mode": cfg.provider_mode,
                "is_mock_provider": cfg.is_mock_provider,
                "demo_mode": cfg.demo_mode,
            },
        }

    @app.post("/api/admin/catalog/sync", dependencies=[Depends(require_admin)])
    def admin_sync_catalog():
        result = svc.sync_catalog_from_upstream()
        return {"ok": True, **result}

    @app.patch("/api/admin/skus/{sku_id}", dependencies=[Depends(require_admin)])
    def admin_update_sku(sku_id: int, body: UpdateSkuBody):
        updated = store_db.update_sku(
            sku_id,
            retail_price_cny=body.retail_price_cny,
            enabled=body.enabled,
            featured=body.featured,
            description=body.description,
            sort_order=body.sort_order,
        )
        if not updated:
            raise ServiceError(404, "SKU_NOT_FOUND", "商品不存在")
        return {"ok": True, "sku": updated}

    @app.post("/api/admin/orders/{external_order_id}/confirm-fulfill", dependencies=[Depends(require_admin)])
    def admin_confirm_fulfill(external_order_id: str, body: ConfirmOrderBody):
        order = svc.fulfill_order(
            external_order_id,
            max_unit_price=body.max_unit_price,
            allow_price_increase=body.allow_price_increase,
            release_voucher_on_precheck_failure=False,
        )
        return {"ok": True, "order": order}

    @app.post("/api/admin/orders/{external_order_id}/sync", dependencies=[Depends(require_admin)])
    def admin_sync_order(external_order_id: str):
        order = svc.sync_order_status(external_order_id)
        return {"ok": True, "order": order}

    @app.post("/api/admin/vouchers", dependencies=[Depends(require_admin)])
    def admin_create_vouchers(body: CreateVouchersBody):
        if body.sku_id is not None and not store_db.get_sku(body.sku_id):
            raise ServiceError(404, "SKU_NOT_FOUND", "指定的商品 SKU 不存在")
        vouchers = store_db.create_vouchers(body.count, sku_id=body.sku_id, note=body.note)
        return {"ok": True, "vouchers": vouchers}

    @app.post("/api/admin/vouchers/{code}/revoke", dependencies=[Depends(require_admin)])
    def admin_revoke_voucher(code: str):
        outcome = store_db.revoke_voucher(code)
        if outcome == "not_found":
            raise ServiceError(404, "VOUCHER_NOT_FOUND", "提货码不存在")
        if outcome == "already_used":
            raise ServiceError(409, "VOUCHER_ALREADY_USED", "该提货码已被使用，无法作废")
        return {"ok": True, "status": "revoked"}

    @app.get("/api/admin/backup", dependencies=[Depends(require_admin)])
    def admin_download_backup():
        data = store_db.export_backup_bytes()
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        return Response(
            content=data,
            media_type="application/octet-stream",
            headers={
                "Content-Disposition": f'attachment; filename="store-backup-{stamp}.db"',
                "Cache-Control": "no-store, no-cache, must-revalidate",
            },
        )

    @app.patch("/api/admin/settings", dependencies=[Depends(require_admin)])
    def admin_update_settings(body: UpdateSettingsBody):
        updates = {k: v for k, v in body.model_dump().items() if v is not None}
        settings = store_db.update_settings(updates)
        return {"ok": True, "settings": settings}

    # --- Static Frontend (with Zero-RTT SSR Inline Bootstrap) ---

    if STATIC_DIR.is_dir():
        app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
        index_path = STATIC_DIR / "index.html"

        @app.get("/favicon.ico", include_in_schema=False)
        def favicon_ico():
            return FileResponse(str(STATIC_DIR / "favicon.ico"), media_type="image/x-icon")

        @app.get("/favicon.svg", include_in_schema=False)
        def favicon_svg():
            return FileResponse(str(STATIC_DIR / "favicon.svg"), media_type="image/svg+xml")

        @app.get("/apple-touch-icon.png", include_in_schema=False)
        def apple_touch_icon():
            return FileResponse(str(STATIC_DIR / "apple-touch-icon.png"), media_type="image/png")

        @app.get("/site.webmanifest", include_in_schema=False)
        def site_webmanifest():
            return FileResponse(str(STATIC_DIR / "site.webmanifest"), media_type="application/manifest+json")

        @app.get("/", include_in_schema=False)
        def index(request: Request):
            if not index_path.is_file():
                return FileResponse(str(index_path))
            template = index_path.read_text(encoding="utf-8")
            marker = "<!--__CX_INLINE_BOOTSTRAP__-->"
            if marker not in template:
                return HTMLResponse(template)
            boot = _build_bootstrap_payload(request)
            safe_json = (
                json.dumps(boot, ensure_ascii=False)
                .replace("<", "\\u003c")
                .replace(">", "\\u003e")
                .replace("&", "\\u0026")
            )
            inline_tag = f'<script id="cx-bootstrap-data" type="application/json">{safe_json}</script>'
            rendered = template.replace(marker, inline_tag, 1)
            site_title = boot.get("settings", {}).get("site_title")
            if site_title:
                import html as html_lib
                rendered = rendered.replace(
                    "<title>ChenXi · Sacred Dawn</title>",
                    f"<title>{html_lib.escape(site_title)}</title>",
                    1,
                )
            return HTMLResponse(rendered)

    return app


app = create_app()
