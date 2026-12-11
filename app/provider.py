"""Pluggable fulfillment & card-redemption provider abstraction with built-in Mock engine.

Replace `MockFulfillmentProvider` with your own HTTP/SDK integration by subclassing
`FulfillmentProvider` and passing it into `StoreService(..., provider=MyProvider())`.
"""
from abc import ABC, abstractmethod
import secrets
import time
import uuid
from typing import Any

# Fictional sample catalog strictly for local full-stack preview and UI integration testing.
SAMPLE_CATALOG_SKUS: list[tuple[int, str, str, float, float]] = [
    # (sku_id, name, category, sample_retail_cny, sample_ref_cost_cny)
    (1, "GPT Plus 菲区", "chatgpt", 120.00, 90.00),
    (27, "Grok Premium 美区", "grok", 220.00, 175.00),
    (105, "Codex 250 点额度", "codex", 88.00, 65.00),
    (8, "GPT Pro 100 菲区", "chatgpt", 699.00, 560.00),
    (9, "GPT Pro 200 菲区", "chatgpt", 1099.00, 890.00),
    (10, "GPT Pro 100 智利区", "chatgpt", 680.00, 540.00),
    (13, "GPT Go 印度区", "chatgpt", 45.00, 30.00),
    (101, "GPT 半价 Plus 菲区", "chatgpt", 68.00, 50.00),
    (106, "Codex 500 点额度", "codex", 168.00, 128.00),
    (107, "Codex 1000 点额度", "codex", 320.00, 250.00),
    (28, "Grok Super 美区", "grok", 399.00, 320.00),
]

ORDER_TERMINAL_STATUSES = frozenset({"delivered", "completed", "success", "succeeded", "failed", "cancelled", "expired"})


class ProviderError(Exception):
    """Base error raised by a fulfillment/redemption provider."""

    def __init__(self, message: str, *, http_status: int = 502, error_code: str = "PROVIDER_ERROR", payload: dict | None = None):
        super().__init__(message)
        self.http_status = http_status
        self.error_code = error_code
        self.payload = payload or {}


class ProviderPriceChangedError(ProviderError):
    """Raised when provider cost exceeds allowed retail price guard."""

    def __init__(self, message: str = "商品参考价已变动"):
        super().__init__(message, http_status=409, error_code="PRICE_CHANGED")


class ProviderOrderUncertainError(ProviderError):
    """Raised when order creation times out and status cannot be immediately confirmed."""

    def __init__(self, message: str = "履约建单超时，状态待核对"):
        super().__init__(message, http_status=504, error_code="ORDER_UNCERTAIN")


class FulfillmentProvider(ABC):
    """Abstract interface for order fulfillment and card redemption channels."""

    @abstractmethod
    def wallet(self) -> dict[str, Any]:
        """Return channel wallet balance summary."""

    @abstractmethod
    def catalog(self) -> dict[str, Any]:
        """Return available SKUs and reference prices."""

    @abstractmethod
    def place_order(
        self,
        sku_id: int,
        external_order_id: str | None = None,
        customer_ref: str | None = None,
        max_unit_price: float | None = None,
        allow_price_increase: bool = False,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        """Create an idempotent fulfillment order."""

    @abstractmethod
    def get_order(self, system_order_id: str | None = None, external_order_id: str | None = None) -> dict[str, Any]:
        """Fetch latest order fulfillment state and delivery content."""

    @abstractmethod
    def precheck(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Precheck whether a card code is valid for redemption."""

    @abstractmethod
    def submit(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Submit a card redemption task and return a polling token."""

    @abstractmethod
    def status(self, token: str) -> dict[str, Any]:
        """Poll asynchronous card redemption progress by token."""

    @abstractmethod
    def card_status(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Query current card status without redeeming."""

    @abstractmethod
    def action(self, op: str, payload: dict[str, Any]) -> dict[str, Any]:
        """Submit optional interactive verification action for an in-flight task."""


class MockFulfillmentProvider(FulfillmentProvider):
    """Self-contained in-memory mock provider for full-stack local development & UI demos.

    Testing tips for frontend/backend integration:
    - Order fulfillment: starts as `pending`, transitions to `delivered` with a mock card code after 1 second
      (or immediately when `instant_deliver=True`), letting you observe live auto-polling in the UI.
    - Card precheck/status: any code containing `INVALID` returns `invalid`; containing `USED` returns `used`;
      all other codes return `valid`.
    - Card redeem polling: 1st `status()` call returns `pending`, 2nd call returns `success` with mock receipt.
    """

    def __init__(self, *, instant_deliver: bool = False):
        self._instant_deliver = instant_deliver
        self._orders: dict[str, dict[str, Any]] = {}
        self._redeems: dict[str, dict[str, Any]] = {}
        self._balance_credits: float = 1000.00

    def wallet(self) -> dict[str, Any]:
        return {
            "ok": True,
            "wallet": {
                "available_credits": round(self._balance_credits, 2),
                "held_credits": 0.0,
                "mode": "mock",
            },
        }

    def catalog(self) -> dict[str, Any]:
        return {
            "ok": True,
            "items": [
                {
                    "sku_id": sku_id,
                    "name": name,
                    "category": cat,
                    "available": True,
                    "unit_price_cny": cost,
                    "currency": "CNY",
                }
                for sku_id, name, cat, _retail, cost in SAMPLE_CATALOG_SKUS
            ],
            "currency": "CNY",
        }

    def place_order(
        self,
        sku_id: int,
        external_order_id: str | None = None,
        customer_ref: str | None = None,
        max_unit_price: float | None = None,
        allow_price_increase: bool = False,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        ext_id = external_order_id or ("MOCK-" + uuid.uuid4().hex[:12].upper())
        if ext_id in self._orders:
            return {"ok": True, "order": self._orders[ext_id]}

        sku = next((s for s in SAMPLE_CATALOG_SKUS if s[0] == int(sku_id)), None)
        if not sku:
            raise ProviderError("示例商品不存在", http_status=404, error_code="SKU_UNLISTED")

        ref_cost = sku[4]
        if max_unit_price is not None and not allow_price_increase and ref_cost > float(max_unit_price):
            raise ProviderPriceChangedError(f"当前参考成本 {ref_cost} 超出设定的最高保护价 {max_unit_price}")

        now = int(time.time())
        card_code = f"MOCK-CARD-{sku[0]:03d}-{secrets.token_hex(4).upper()}"
        delivered_now = self._instant_deliver
        order = {
            "system_order_id": "SIM-" + secrets.token_hex(4).upper(),
            "external_order_id": ext_id,
            "sku_id": sku[0],
            "name": sku[1],
            "status": "delivered" if delivered_now else "pending",
            "created_at": now,
            "paid_at": now,
            "delivered_at": now if delivered_now else None,
            "unit_price_cny": ref_cost,
            "card": card_code if delivered_now else None,
            "_pending_card": card_code,
            "note": "内置模拟履约引擎交付凭证（仅用于本地联调测试）",
            "demo": True,
        }
        self._orders[ext_id] = order
        public_copy = {k: v for k, v in order.items() if not k.startswith("_")}
        return {"ok": True, "order": public_copy}

    def get_order(self, system_order_id: str | None = None, external_order_id: str | None = None) -> dict[str, Any]:
        order = None
        if external_order_id and external_order_id in self._orders:
            order = self._orders[external_order_id]
        elif system_order_id:
            order = next((o for o in self._orders.values() if o["system_order_id"] == system_order_id), None)
        if not order:
            raise ProviderError("未找到模拟订单", http_status=404, error_code="ORDER_NOT_FOUND")

        if order["status"] == "pending" and int(time.time()) - order["created_at"] >= 1:
            order["status"] = "delivered"
            order["delivered_at"] = int(time.time())
            order["card"] = order["_pending_card"]

        public_copy = {k: v for k, v in order.items() if not k.startswith("_")}
        return {"ok": True, "order": public_copy}

    def precheck(self, payload: dict[str, Any]) -> dict[str, Any]:
        card = str(payload.get("card") or "").strip()
        upper = card.upper()
        if "INVALID" in upper or upper.startswith("BAD-"):
            return {"ok": True, "status": "invalid", "message": "模拟预检：该测试卡密无效"}
        if "USED" in upper:
            return {"ok": True, "status": "used", "message": "模拟预检：该测试卡密已被使用"}
        return {"ok": True, "status": "valid", "card": card, "message": "模拟预检通过：卡密处于可激活状态"}

    def submit(self, payload: dict[str, Any]) -> dict[str, Any]:
        card = str(payload.get("card") or "").strip()
        token = "mock-tok-" + secrets.token_hex(6)
        self._redeems[token] = {
            "token": token,
            "card": card,
            "email": payload.get("email"),
            "polls": 0,
            "status": "pending",
        }
        return {"ok": True, "status": "pending", "token": token, "message": "已提交至模拟核销队列"}

    def status(self, token: str) -> dict[str, Any]:
        rec = self._redeems.get(token)
        if not rec:
            raise ProviderError("未找到兑换任务", http_status=404, error_code="REDEEM_NOT_FOUND")
        rec["polls"] += 1
        if rec["polls"] >= 2:
            rec["status"] = "success"
        email_tip = f"（目标账号：{rec['email']}）" if rec.get("email") else ""
        return {
            "ok": True,
            "status": rec["status"],
            "token": token,
            "result": f"ACTIVATED-{rec['card'][-6:]}" if rec["status"] == "success" else None,
            "message": f"模拟核销激活已完成{email_tip}" if rec["status"] == "success" else "模拟核销引擎正在处理中…",
            "demo": True,
        }

    def card_status(self, payload: dict[str, Any]) -> dict[str, Any]:
        card = str(payload.get("card") or "").upper()
        if "INVALID" in card or card.startswith("BAD-"):
            return {"ok": True, "status": "invalid"}
        if "USED" in card:
            return {"ok": True, "status": "used"}
        return {"ok": True, "status": "valid"}

    def action(self, op: str, payload: dict[str, Any]) -> dict[str, Any]:
        token = str(payload.get("token") or "")
        if token in self._redeems:
            self._redeems[token]["status"] = "success"
        return {"ok": True, "status": "accepted", "op": op, "message": f"模拟补充指令 {op} 已受理"}
