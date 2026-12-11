"""End-to-end integration tests for the sanitized Sacred Dawn full-stack template."""
import json
from pathlib import Path
import re
import tempfile
import unittest

from fastapi.testclient import TestClient

from app.config import AppConfig
from app.db import StoreDB
from app.main import create_app
from app.provider import MockFulfillmentProvider
from app.service import StoreService


class FullStackIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmpdir.name) / "test_store.db"
        self.config = AppConfig(
            provider_mode="mock",
            provider_api_base="",
            provider_api_key="",
            db_path=self.db_path,
            session_secret="test-session-secret-0123456789abcdef",
            admin_password_env="",
            site_title="Sacred Dawn Demo Store",
            demo_mode=True,
        )
        self.db = StoreDB(self.db_path, default_site_title=self.config.site_title, data_secret=self.config.session_secret)
        self.addCleanup(self.db.close)
        self.provider = MockFulfillmentProvider(instant_deliver=True)
        self.service = StoreService(self.config, self.db, provider=self.provider, public_sync_cooldown=0.0)
        self.app = create_app(config=self.config, db=self.db, service=self.service, rate_limit_max=100)
        self.client = TestClient(self.app)

    def tearDown(self):
        self.db.close()
        self.tmpdir.cleanup()

    def _setup_admin(self, password: str = "demo-admin-123"):
        r = self.client.post("/api/admin/setup", json={"password": password})
        self.assertEqual(r.status_code, 200)

    def test_ssr_homepage_assets_and_favicons(self):
        res = self.client.get("/")
        self.assertEqual(res.status_code, 200)
        self.assertIn("卡密自助兑换", res.text)
        m = re.search(r'<script id="cx-bootstrap-data" type="application/json">(.*?)</script>', res.text)
        self.assertIsNotNone(m)
        boot = json.loads(m.group(1))
        self.assertTrue(boot["ok"])
        self.assertEqual(len(boot["catalog"]), 11)
        for sku in boot["catalog"]:
            self.assertNotIn("cost_price_cny", sku)

        for path, ct in (
            ("/favicon.ico", "image/x-icon"),
            ("/favicon.svg", "image/svg+xml"),
            ("/apple-touch-icon.png", "image/png"),
            ("/site.webmanifest", "application/manifest+json"),
            ("/static/styles.css", "text/css"),
            ("/static/app.js", "javascript"),
        ):
            r = self.client.get(path)
            self.assertEqual(r.status_code, 200, path)
            self.assertIn(ct, r.headers.get("content-type", ""), path)

    def test_manual_order_and_admin_confirm_fulfill_flow(self):
        created = self.client.post("/api/shop/orders", json={"sku_id": 1, "customer_ref": "alice@example.com"})
        self.assertEqual(created.status_code, 200)
        order = created.json()["order"]
        self.assertEqual(order["payment_status"], "unpaid")
        self.assertEqual(order["fulfillment_status"], "awaiting_payment")

        # Unauthenticated admin access must be blocked
        self.assertEqual(self.client.get("/api/admin/dashboard").status_code, 401)
        self.assertEqual(self.client.get("/api/admin/panel.js").status_code, 401)

        self._setup_admin()
        self.assertEqual(self.client.get("/api/admin/panel.js").status_code, 200)

        fulfill = self.client.post(f"/api/admin/orders/{order['external_order_id']}/confirm-fulfill", json={})
        self.assertEqual(fulfill.status_code, 200)
        self.assertEqual(fulfill.json()["order"]["fulfillment_status"], "delivered")

        lookup = self.client.get(
            f"/api/shop/orders/{order['external_order_id']}",
            params={"query_code": order["query_code"], "refresh": "true"},
        )
        self.assertEqual(lookup.status_code, 200)
        pub_order = lookup.json()["order"]
        self.assertEqual(pub_order["fulfillment_status"], "delivered")
        self.assertTrue(pub_order["card"].startswith("MOCK-CARD-"))
        self.assertNotIn("cost_price_cny", pub_order)

    def test_voucher_auto_checkout_and_revoke(self):
        self._setup_admin()
        gen = self.client.post("/api/admin/vouchers", json={"sku_id": 27, "count": 2, "note": "colleague-demo"})
        self.assertEqual(gen.status_code, 200)
        v1, v2 = gen.json()["vouchers"]

        # Revoke second voucher and confirm it cannot be redeemed
        rev = self.client.post(f"/api/admin/vouchers/{v2['code']}/revoke")
        self.assertEqual(rev.status_code, 200)
        fail_buy = self.client.post("/api/shop/orders", json={"sku_id": 27, "voucher_code": v2["code"]})
        self.assertEqual(fail_buy.status_code, 400)

        # Use first voucher for instant fulfillment
        buy = self.client.post("/api/shop/orders", json={"sku_id": 27, "voucher_code": v1["code"], "customer_ref": "bob@example.com"})
        self.assertEqual(buy.status_code, 200)
        order = buy.json()["order"]
        self.assertEqual(order["payment_method"], "voucher")
        self.assertEqual(order["fulfillment_status"], "delivered")
        self.assertTrue(order["card"].startswith("MOCK-CARD-"))

    def test_card_precheck_and_async_redeem_polling(self):
        bad = self.client.post("/api/redeem/precheck", json={"card": "BAD-TEST-0001"})
        self.assertEqual(bad.status_code, 200)
        self.assertEqual(bad.json()["status"], "invalid")

        good = self.client.post("/api/redeem/precheck", json={"card": "MOCK-CARD-001-ABCD"})
        self.assertEqual(good.status_code, 200)
        self.assertEqual(good.json()["status"], "valid")

        sub = self.client.post("/api/redeem/submit", json={"card": "MOCK-CARD-001-ABCD", "extra": {"email": "u@example.com"}})
        self.assertEqual(sub.status_code, 200)
        token = sub.json()["token"]
        self.assertEqual(sub.json()["status"], "pending")

        p1 = self.client.post("/api/redeem/status", json={"token": token})
        self.assertEqual(p1.json()["status"], "pending")
        p2 = self.client.post("/api/redeem/status", json={"token": token})
        self.assertEqual(p2.json()["status"], "success")
        self.assertIn("ACTIVATED-", p2.json()["result"])

    def test_admin_sku_edit_settings_and_hot_backup(self):
        self._setup_admin()
        upd = self.client.patch("/api/admin/skus/1", json={"retail_price_cny": 135.0, "featured": True})
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.json()["sku"]["retail_price_cny"], 135.0)

        st = self.client.patch("/api/admin/settings", json={"support_contact": "demo@example.com"})
        self.assertEqual(st.status_code, 200)
        self.assertEqual(st.json()["settings"]["support_contact"], "demo@example.com")

        bkp = self.client.get("/api/admin/backup")
        self.assertEqual(bkp.status_code, 200)
        self.assertTrue(bkp.content.startswith(b"SQLite format 3\x00"))


if __name__ == "__main__":
    unittest.main()
