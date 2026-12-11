"""Business orchestration layer bridging StoreDB and pluggable FulfillmentProvider."""
import hmac
import secrets
import time
import uuid

from app.config import AppConfig
from app.db import StoreDB
from app.provider import (
    FulfillmentProvider,
    MockFulfillmentProvider,
    ORDER_TERMINAL_STATUSES,
    ProviderError,
    ProviderOrderUncertainError,
    ProviderPriceChangedError,
)


class ServiceError(Exception):
    """Domain-level HTTP error returned cleanly by FastAPI routes."""

    def __init__(self, status_code: int, code: str, message: str, detail: dict | None = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.detail = detail or {}


class StoreService:
    def __init__(
        self,
        config: AppConfig,
        db: StoreDB,
        provider: FulfillmentProvider | None = None,
        *,
        public_sync_cooldown: float = 2.0,
    ):
        self.config = config
        self.db = db
        self._provider: FulfillmentProvider = provider or MockFulfillmentProvider()
        self._public_sync_cooldown = max(0.0, float(public_sync_cooldown))
        self._last_public_sync: dict[str, float] = {}

    def _get_provider(self) -> FulfillmentProvider:
        return self._provider

    @staticmethod
    def sanitize_public_sku(sku: dict) -> dict:
        return {
            "sku_id": sku["sku_id"],
            "name": sku["name"],
            "category": sku["category"],
            "retail_price_cny": sku["retail_price_cny"],
            "description": sku.get("description") or "",
            "featured": bool(sku.get("featured", 0)),
            "available": bool(sku["enabled"] and sku["upstream_available"]),
        }

    @staticmethod
    def sanitize_public_order(order: dict, settings: dict | None = None) -> dict:
        payload = order.get("upstream_payload") or {}
        provider_order = payload.get("order") if isinstance(payload, dict) else {}
        if not isinstance(provider_order, dict):
            provider_order = {}
        fulfillment_status = order.get("fulfillment_status")
        public_error = None
        if fulfillment_status == "uncertain":
            public_error = "订单正在同步确认中，请勿重复提交，请稍后刷新查询或联系客服。"
        elif fulfillment_status == "failed" and order.get("error_message"):
            public_error = "订单履约暂未成功，请凭订单号联系客服处理。"

        result = {
            "external_order_id": order["external_order_id"],
            "query_code": order["query_code"],
            "sku_id": order["sku_id"],
            "sku_name": order["sku_name"],
            "customer_ref": order["customer_ref"],
            "sell_price_cny": order["sell_price_cny"],
            "payment_method": order["payment_method"],
            "payment_status": order["payment_status"],
            "fulfillment_status": fulfillment_status,
            "error_message": public_error,
            "created_at": order["created_at"],
            "updated_at": order["updated_at"],
            "paid_at": order["paid_at"],
            "delivered_at": order["delivered_at"],
        }
        for safe_key in ("card", "cards", "delivery", "content", "redeem_code", "message", "note"):
            if safe_key in provider_order and provider_order[safe_key] is not None:
                result[safe_key] = provider_order[safe_key]
        if settings and order["payment_status"] == "unpaid":
            result["payment_instructions"] = settings.get("payment_instructions", "")
            result["support_contact"] = settings.get("support_contact", "")
        return result

    @staticmethod
    def _sanitize_public_redeem_resp(resp: dict) -> dict:
        if not isinstance(resp, dict):
            return {"ok": True}
        allowed = {
            "ok",
            "status",
            "state",
            "token",
            "message",
            "card",
            "result",
            "data",
            "next_action",
            "op",
            "required",
            "fields",
            "demo",
        }
        return {k: v for k, v in resp.items() if k in allowed}

    def list_public_catalog(self) -> list[dict]:
        return [self.sanitize_public_sku(s) for s in self.db.list_skus(only_enabled=True)]

    def create_shop_order(self, sku_id: int, customer_ref: str | None = None, voucher_code: str | None = None) -> dict:
        sku = self.db.get_sku(sku_id)
        if not sku or not sku["enabled"] or not sku["upstream_available"]:
            raise ServiceError(404, "SKU_UNAVAILABLE", "所选商品不存在或已下架")

        clean_ref = customer_ref.strip() if isinstance(customer_ref, str) and customer_ref.strip() else None
        if clean_ref and len(clean_ref) > 128:
            raise ServiceError(400, "INVALID_CUSTOMER_REF", "联系备注/账号信息不能超过 128 个字符")

        external_order_id = "CX-" + uuid.uuid4().hex[:20].upper()
        query_code = secrets.token_hex(4).upper()
        clean_voucher = voucher_code.strip().upper() if isinstance(voucher_code, str) and voucher_code.strip() else None
        settings = self.db.get_public_settings()

        if not clean_voucher:
            created = self.db.create_local_order(
                {
                    "external_order_id": external_order_id,
                    "query_code": query_code,
                    "sku_id": sku["sku_id"],
                    "sku_name": sku["name"],
                    "customer_ref": clean_ref,
                    "sell_price_cny": sku["retail_price_cny"],
                    "payment_method": "manual",
                    "payment_status": "unpaid",
                    "fulfillment_status": "awaiting_payment",
                }
            )
            return self.sanitize_public_order(created, settings)

        reserved = self.db.reserve_voucher_for_order(clean_voucher, sku["sku_id"], external_order_id)
        if not reserved:
            raise ServiceError(400, "INVALID_VOUCHER", "提货码无效、已使用或不适用于该商品")

        now = int(time.time())
        self.db.create_local_order(
            {
                "external_order_id": external_order_id,
                "query_code": query_code,
                "sku_id": sku["sku_id"],
                "sku_name": sku["name"],
                "customer_ref": clean_ref,
                "sell_price_cny": sku["retail_price_cny"],
                "payment_method": "voucher",
                "voucher_code": reserved["code"],
                "payment_status": "paid",
                "fulfillment_status": "submitting",
                "paid_at": now,
            }
        )

        fulfilled = self.fulfill_order(
            external_order_id,
            max_unit_price=sku["retail_price_cny"],
            allow_price_increase=False,
            release_voucher_on_precheck_failure=True,
            mask_public_errors=True,
        )
        return self.sanitize_public_order(fulfilled, settings)

    def fulfill_order(
        self,
        external_order_id: str,
        *,
        max_unit_price: float | None = None,
        allow_price_increase: bool = False,
        release_voucher_on_precheck_failure: bool = False,
        mask_public_errors: bool = False,
    ) -> dict:
        order = self.db.get_order(external_order_id)
        if not order:
            raise ServiceError(404, "ORDER_NOT_FOUND", "本地订单不存在")

        if order["system_order_id"] or order["fulfillment_status"] in ("pending", "delivered"):
            return self.sync_order_status(external_order_id, mask_public_errors=mask_public_errors)

        provider = self._get_provider()
        now = int(time.time())
        if order["payment_status"] != "paid":
            order = self.db.update_local_order(
                external_order_id,
                payment_status="paid",
                fulfillment_status="submitting",
                paid_at=order.get("paid_at") or now,
                error_message=None,
            )

        try:
            resp = provider.place_order(
                sku_id=order["sku_id"],
                external_order_id=external_order_id,
                customer_ref=order["customer_ref"],
                max_unit_price=max_unit_price,
                allow_price_increase=allow_price_increase,
            )
        except ProviderOrderUncertainError as exc:
            self.db.update_local_order(external_order_id, fulfillment_status="uncertain", error_message=str(exc))
            raise ServiceError(504, "ORDER_STATE_UNCERTAIN", str(exc), {"external_order_id": external_order_id}) from exc
        except ProviderPriceChangedError as exc:
            self._handle_precreation_failure(order, str(exc), release_voucher_on_precheck_failure)
            msg = "当前商品参考价有波动，提货码未扣除，请稍后重试。" if mask_public_errors else str(exc)
            raise ServiceError(409, "PRICE_CHANGED", msg) from exc
        except ProviderError as exc:
            if exc.http_status in (400, 401, 403, 404, 409):
                self._handle_precreation_failure(order, str(exc), release_voucher_on_precheck_failure)
            else:
                self.db.update_local_order(external_order_id, fulfillment_status="failed", error_message=str(exc))
            msg = "履约通道暂时繁忙，请稍后再试。" if mask_public_errors else str(exc)
            raise ServiceError(exc.http_status or 502, exc.error_code, msg, exc.payload) from exc

        return self._apply_provider_order_response(external_order_id, resp)

    def _handle_precreation_failure(self, order: dict, err_msg: str, release_voucher: bool) -> None:
        updates = {"fulfillment_status": "failed", "error_message": err_msg}
        if release_voucher and order.get("voucher_code"):
            self.db.release_voucher(order["voucher_code"])
            updates["payment_status"] = "refunded"
        self.db.update_local_order(order["external_order_id"], **updates)

    def _apply_provider_order_response(self, external_order_id: str, resp: dict) -> dict:
        provider_order = resp.get("order") if isinstance(resp, dict) else None
        if not isinstance(provider_order, dict):
            provider_order = {}
        provider_status = str(provider_order.get("status") or "pending").lower()
        if provider_status in {"delivered", "completed", "success", "succeeded"}:
            fulfillment_status = "delivered"
        elif provider_status in {"failed", "failure", "rejected", "cancelled", "canceled", "refunded", "expired"}:
            fulfillment_status = "failed"
        else:
            fulfillment_status = "pending"

        return self.db.update_local_order(
            external_order_id,
            system_order_id=provider_order.get("system_order_id"),
            cost_price_cny=provider_order.get("unit_price_cny"),
            amount_u_micro=provider_order.get("amount_u_micro"),
            fulfillment_status=fulfillment_status,
            upstream_status=provider_status,
            upstream_payload=resp,
            error_message=None,
            paid_at=provider_order.get("paid_at"),
            delivered_at=provider_order.get("delivered_at"),
        )

    def sync_order_status(self, external_order_id: str, *, mask_public_errors: bool = False) -> dict:
        order = self.db.get_order(external_order_id)
        if not order:
            raise ServiceError(404, "ORDER_NOT_FOUND", "订单不存在")
        if order["payment_status"] != "paid" and not order["system_order_id"]:
            return order

        provider = self._get_provider()
        try:
            resp = provider.get_order(
                system_order_id=order.get("system_order_id"),
                external_order_id=external_order_id,
            )
        except ProviderError as exc:
            if exc.http_status == 404 or exc.error_code == "ORDER_NOT_FOUND":
                return self.db.update_local_order(
                    external_order_id,
                    fulfillment_status="failed",
                    error_message="履约引擎未找到对应订单",
                )
            msg = "暂时无法同步订单状态，请稍后再试。" if mask_public_errors else str(exc)
            raise ServiceError(exc.http_status or 502, exc.error_code, msg) from exc

        return self._apply_provider_order_response(external_order_id, resp)

    def lookup_public_order(self, external_order_id: str, query_code: str, *, refresh: bool = False) -> dict:
        order = self.db.get_order(external_order_id.strip())
        if not order or not hmac.compare_digest(order["query_code"], query_code.strip().upper()):
            raise ServiceError(404, "ORDER_NOT_FOUND", "订单号或查询码不正确")
        if refresh and order["payment_status"] == "paid" and order["fulfillment_status"] not in ORDER_TERMINAL_STATUSES:
            ext_id = order["external_order_id"]
            now_mono = time.monotonic()
            last_ts = self._last_public_sync.get(ext_id, -1e9)
            if now_mono - last_ts >= self._public_sync_cooldown:
                if len(self._last_public_sync) >= 2048:
                    cutoff = now_mono - 300.0
                    self._last_public_sync = {k: v for k, v in self._last_public_sync.items() if v >= cutoff}
                self._last_public_sync[ext_id] = now_mono
                order = self.sync_order_status(ext_id, mask_public_errors=True)
        settings = self.db.get_public_settings()
        return self.sanitize_public_order(order, settings)

    # --- Admin operations ---

    def sync_catalog_from_upstream(self) -> dict:
        try:
            resp = self._get_provider().catalog()
        except ProviderError as exc:
            raise ServiceError(exc.http_status or 502, exc.error_code, str(exc)) from exc
        items = resp.get("items") or []
        synced_count = self.db.sync_upstream_catalog(items)
        return {"synced_count": synced_count, "items_count": len(items)}

    def fetch_wallet_snapshot(self) -> dict:
        try:
            resp = self._get_provider().wallet()
            return {"configured": True, "demo": self.config.is_mock_provider, **(resp.get("wallet") or {})}
        except ProviderError as exc:
            return {"configured": True, "error": str(exc)}

    # --- Redeem operations ---

    def redeem_precheck(self, card: str, extra: dict | None = None) -> dict:
        clean_card = (card or "").strip()
        if not clean_card:
            raise ServiceError(400, "INVALID_CARD", "请输入卡密")
        payload = {**(extra or {}), "card": clean_card}
        try:
            resp = self._get_provider().precheck(payload)
        except ProviderError as exc:
            raise ServiceError(exc.http_status or 502, exc.error_code, str(exc)) from exc
        status_text = str(resp.get("status") or resp.get("state") or "checked")
        self.db.create_redeem_log(clean_card, f"precheck:{status_text}", detail=resp)
        return self._sanitize_public_redeem_resp(resp)

    def redeem_submit(self, card: str, extra: dict | None = None) -> dict:
        clean_card = (card or "").strip()
        if not clean_card:
            raise ServiceError(400, "INVALID_CARD", "请输入卡密")
        payload = {**(extra or {}), "card": clean_card}
        try:
            resp = self._get_provider().submit(payload)
        except ProviderError as exc:
            raise ServiceError(exc.http_status or 502, exc.error_code, str(exc)) from exc
        status_text = str(resp.get("status") or resp.get("state") or "pending")
        token = resp.get("token")
        self.db.create_redeem_log(clean_card, status_text, token=token, detail=resp)
        return self._sanitize_public_redeem_resp(resp)

    def redeem_status(self, token: str) -> dict:
        clean_token = (token or "").strip()
        if not clean_token:
            raise ServiceError(400, "INVALID_TOKEN", "缺少兑换查询 token")
        try:
            resp = self._get_provider().status(clean_token)
        except ProviderError as exc:
            raise ServiceError(exc.http_status or 502, exc.error_code, str(exc)) from exc
        status_text = str(resp.get("status") or resp.get("state") or "unknown")
        self.db.update_redeem_log_by_token(clean_token, status_text, detail=resp)
        return self._sanitize_public_redeem_resp(resp)

    def redeem_card_status(self, payload: dict) -> dict:
        if not isinstance(payload, dict) or not payload:
            raise ServiceError(400, "INVALID_PAYLOAD", "请提供查询参数（至少包含卡密）")
        try:
            return self._sanitize_public_redeem_resp(self._get_provider().card_status(payload))
        except ProviderError as exc:
            raise ServiceError(exc.http_status or 502, exc.error_code, str(exc)) from exc

    def redeem_action(self, op: str, payload: dict) -> dict:
        clean_op = (op or "").strip()
        if not clean_op or not isinstance(payload, dict) or not str(payload.get("token") or "").strip():
            raise ServiceError(400, "INVALID_ACTION_PAYLOAD", "请提供操作名 op 与有效的 token")
        try:
            resp = self._get_provider().action(clean_op, payload)
        except ProviderError as exc:
            raise ServiceError(exc.http_status or 502, exc.error_code, str(exc)) from exc
        token = str(payload["token"]).strip()
        status_text = str(resp.get("status") or "action_submitted")
        self.db.update_redeem_log_by_token(token, status_text, detail=resp)
        return self._sanitize_public_redeem_resp(resp)
