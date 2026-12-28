import json
import os
import tempfile
import unittest
from contextlib import ExitStack
from unittest.mock import MagicMock, patch

import httpx
from fastapi import FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import db as db_module
from app import storage
from app.models.user import Base, User, YouTubeConnection
from app.routes import auth as auth_routes
from app.routes import youtube as youtube_routes
from app.services import email as email_service
from app.services import sessions as sessions_service


class YouTubePersistenceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)

        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)

        db_path = os.path.join(self.tmpdir.name, "test.db")
        self.engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
        self.addCleanup(self.engine.dispose)

        Base.metadata.create_all(bind=self.engine)
        self.TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)

        stack.enter_context(patch.object(db_module, "engine", self.engine))
        stack.enter_context(patch.object(db_module, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(sessions_service, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(auth_routes, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(storage, "_use_youtube_db", return_value=True))
        stack.enter_context(patch.object(storage, "DATA_DIR", self.tmpdir.name))
        stack.enter_context(patch.object(storage, "UPLOAD_DIR", self.tmpdir.name))
        stack.enter_context(patch.object(youtube_routes, "YOUTUBE_CLIENT_ID", "test-client"))
        stack.enter_context(patch.object(youtube_routes, "YOUTUBE_CLIENT_SECRET", "test-secret"))
        stack.enter_context(patch.object(youtube_routes, "YOUTUBE_REDIRECT_URI", "http://test/api/youtube/callback"))
        stack.enter_context(patch.object(youtube_routes, "FRONTEND_ORIGIN", "https://encore.example"))
        stack.enter_context(patch.object(youtube_routes, "CORS_ORIGINS", ["https://encore.example"]))
        stack.enter_context(patch.object(youtube_routes.youtube_service, "channel_stats", return_value={}))
        youtube_routes._YT_REFRESHED_AT.clear()

        self.app = FastAPI()
        self.app.include_router(auth_routes.router, prefix="/api/auth")
        self.app.include_router(youtube_routes.router, prefix="/api/youtube")

        def override_get_db():
            db = self.TestingSessionLocal()
            try:
                yield db
            finally:
                db.close()

        self.app.dependency_overrides[db_module.get_db] = override_get_db

        with self.TestingSessionLocal() as db:
            user = User(
                id="user_yt_1",
                email="creator@example.com",
                name="Creator",
                auth_provider="local",
                onboarded=True,
            )
            user.set_password("StrongPass123!")
            db.add(user)
            db.commit()

    async def test_youtube_connection_persists_across_logout_and_signin(self):
        storage.save_youtube_connection(
            "user_yt_1",
            {
                "refreshToken": "refresh_abc",
                "channelId": "UC123",
                "channelTitle": "Studio Encore",
                "subscriberCount": 420,
                "scope": "youtube.upload youtube.readonly",
            },
        )
        # Clear in-memory refresh cache and simulate JSON file loss on ephemeral disk
        youtube_routes._YT_REFRESHED_AT.clear()
        json_path = os.path.join(self.tmpdir.name, "youtube_connections.json")
        if os.path.exists(json_path):
            os.remove(json_path)

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
            signin1 = await client.post(
                "/api/auth/signin",
                json={"email": "creator@example.com", "password": "StrongPass123!"},
            )
            self.assertEqual(signin1.status_code, 200)
            token1 = signin1.json()["accessToken"]

            logout = await client.post("/api/auth/logout", headers={"Authorization": f"Bearer {token1}"})
            self.assertEqual(logout.status_code, 200)

            signin2 = await client.post(
                "/api/auth/signin",
                json={"email": "creator@example.com", "password": "StrongPass123!"},
            )
            self.assertEqual(signin2.status_code, 200)
            token2 = signin2.json()["accessToken"]

            status_res = await client.get(
                "/api/youtube/status",
                headers={"Authorization": f"Bearer {token2}"},
            )
            self.assertEqual(status_res.status_code, 200)
            self.assertEqual(status_res.headers.get("cache-control"), "no-store")
            body = status_res.json()
            self.assertTrue(body["connected"])
            self.assertEqual(body["channelTitle"], "Studio Encore")
            self.assertEqual(body["subscriberCount"], 420)

    def test_youtube_oauth_state_db_roundtrip_and_expiry(self):
        future = storage.now_ms() + 60_000
        storage.save_youtube_state("state_ok", "user_yt_1", future, return_origin="https://encore.example")
        found = storage.pop_youtube_state("state_ok")
        self.assertIsNotNone(found)
        self.assertEqual(found["userId"], "user_yt_1")
        self.assertEqual(found["returnOrigin"], "https://encore.example")
        # Consumed once
        self.assertIsNone(storage.pop_youtube_state("state_ok"))

        past = storage.now_ms() - 1000
        storage.save_youtube_state("state_old", "user_yt_1", past, return_origin="https://encore.example")
        self.assertIsNone(storage.pop_youtube_state("state_old"))

    async def test_youtube_callback_reuses_existing_refresh_token_and_return_origin(self):
        storage.save_youtube_connection(
            "user_yt_1",
            {
                "refreshToken": "existing_refresh_token",
                "channelId": "UCold",
                "channelTitle": "Old Title",
            },
        )
        storage.save_youtube_state(
            "state_reconsent",
            "user_yt_1",
            storage.now_ms() + 60_000,
            return_origin="https://encore.example",
        )

        token_resp = MagicMock(status_code=200)
        token_resp.json.return_value = {"access_token": "acc_123", "scope": "youtube.upload"}

        channel_resp = MagicMock(status_code=200)
        channel_resp.json.return_value = {
            "items": [
                {
                    "id": "UCnew",
                    "snippet": {"title": "Fresh Title"},
                    "statistics": {"subscriberCount": "99"},
                }
            ]
        }

        fake_client = MagicMock()

        async def fake_post(*args, **kwargs):
            return token_resp

        async def fake_get(*args, **kwargs):
            return channel_resp

        fake_client.post = fake_post
        fake_client.get = fake_get
        fake_cm = MagicMock()

        async def fake_aenter(*args, **kwargs):
            return fake_client

        async def fake_aexit(*args, **kwargs):
            return False

        fake_cm.__aenter__ = fake_aenter
        fake_cm.__aexit__ = fake_aexit

        with patch.object(youtube_routes.httpx, "AsyncClient", return_value=fake_cm):
            res = await youtube_routes.youtube_callback(code="auth_code", state="state_reconsent", error=None)

        self.assertEqual(res.status_code, 307)
        self.assertEqual(res.headers["location"], "https://encore.example/settings?youtube=connected")
        conn = storage.get_youtube_connection("user_yt_1")
        self.assertEqual(conn["refreshToken"], "existing_refresh_token")
        self.assertEqual(conn["channelTitle"], "Fresh Title")
        self.assertEqual(conn["subscriberCount"], 99)

    def test_migrate_legacy_youtube_connections_does_not_overwrite_db(self):
        with self.TestingSessionLocal() as db:
            db.add(
                YouTubeConnection(
                    user_id="user_keep",
                    refresh_token="db_token",
                    channel_title="DB Channel",
                    updated_at=1000,
                )
            )
            db.commit()

        legacy_path = os.path.join(self.tmpdir.name, "youtube_connections.json")
        with open(legacy_path, "w", encoding="utf-8") as fh:
            json.dump(
                [
                    {
                        "userId": "user_keep",
                        "refreshToken": "stale_json_token",
                        "channelTitle": "Old JSON Channel",
                        "updatedAt": 500,
                    },
                    {
                        "userId": "user_new",
                        "refreshToken": "json_token_new",
                        "channelId": "UCmig",
                        "channelTitle": "Migrated Channel",
                        "subscriberCount": 12,
                        "updatedAt": 2000,
                    },
                ],
                fh,
            )

        count = storage.migrate_legacy_youtube_connections()
        self.assertEqual(count, 1)
        self.assertEqual(storage.get_youtube_connection("user_keep")["refreshToken"], "db_token")
        migrated = storage.get_youtube_connection("user_new")
        self.assertIsNotNone(migrated)
        self.assertEqual(migrated["channelTitle"], "Migrated Channel")
        self.assertEqual(migrated["subscriberCount"], 12)


class ProductionEmailTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)

        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)

        db_path = os.path.join(self.tmpdir.name, "email_test.db")
        self.engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
        self.addCleanup(self.engine.dispose)

        Base.metadata.create_all(bind=self.engine)
        self.TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)

        stack.enter_context(patch.object(db_module, "engine", self.engine))
        stack.enter_context(patch.object(db_module, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(sessions_service, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(auth_routes, "SessionLocal", self.TestingSessionLocal))

        # Isolate all email provider env/globals
        stack.enter_context(patch.dict(os.environ, {
            "BREVO_API_KEY": "",
            "RESEND_API_KEY": "",
            "RESEND_FROM": "",
            "SENDGRID_API_KEY": "",
            "SMTP_HOST": "",
            "SMTP_USER": "",
            "SMTP_PASSWORD": "",
            "EMAILS_FROM": "davemode96@gmail.com",
            "EMAIL_DEBUG_LOG_CODES": "false",
        }, clear=False))
        stack.enter_context(patch.object(email_service, "BREVO_API_KEY", ""))
        stack.enter_context(patch.object(email_service, "RESEND_API_KEY", ""))
        stack.enter_context(patch.object(email_service, "RESEND_FROM", ""))
        stack.enter_context(patch.object(email_service, "SENDGRID_API_KEY", ""))
        stack.enter_context(patch.object(email_service, "SMTP_HOST", ""))
        stack.enter_context(patch.object(email_service, "SMTP_USER", ""))
        stack.enter_context(patch.object(email_service, "SMTP_PASSWORD", ""))
        stack.enter_context(patch.object(email_service, "EMAILS_FROM", "davemode96@gmail.com"))
        stack.enter_context(patch.object(email_service, "EMAIL_DEBUG_LOG_CODES", False))

        self.app = FastAPI()
        self.app.include_router(auth_routes.router, prefix="/api/auth")

        def override_get_db():
            db = self.TestingSessionLocal()
            try:
                yield db
            finally:
                db.close()

        self.app.dependency_overrides[db_module.get_db] = override_get_db

        with self.TestingSessionLocal() as db:
            user = User(
                id="user_email_1",
                email="target@example.com",
                name="Target",
                auth_provider="local",
                onboarded=True,
            )
            user.set_password("StrongPass123!")
            db.add(user)
            db.commit()

    def test_brevo_https_delivery_and_active_provider(self):
        with patch.object(email_service, "BREVO_API_KEY", "xkeysib-test-key"):
            self.assertEqual(email_service.active_email_provider(), "brevo")
            captured = {}
            fake_resp = MagicMock(status_code=201, text='{"messageId":"123"}')
            fake_client = MagicMock()

            def fake_post(url, headers=None, json=None):
                captured["url"] = url
                captured["headers"] = headers
                captured["json"] = json
                return fake_resp

            fake_client.__enter__.return_value = fake_client
            fake_client.__exit__.return_value = False
            fake_client.post.side_effect = fake_post

            with patch.object(email_service.httpx, "Client", return_value=fake_client):
                ok = email_service.send_test_email("recipient@example.com")

            self.assertTrue(ok)
            self.assertEqual(email_service.get_last_email_provider(), "brevo")
            self.assertTrue(captured["url"].endswith("/smtp/email"))
            self.assertEqual(captured["headers"]["api-key"], "xkeysib-test-key")
            self.assertEqual(captured["json"]["sender"]["email"], "davemode96@gmail.com")
            self.assertEqual(captured["json"]["to"], [{"email": "recipient@example.com"}])

    def test_sendgrid_https_delivery(self):
        with patch.object(email_service, "SENDGRID_API_KEY", "SG.test"):
            self.assertEqual(email_service.active_email_provider(), "sendgrid")
            fake_resp = MagicMock(status_code=202, text="")
            fake_client = MagicMock()
            fake_client.__enter__.return_value = fake_client
            fake_client.__exit__.return_value = False
            fake_client.post.return_value = fake_resp

            with patch.object(email_service.httpx, "Client", return_value=fake_client):
                ok = email_service.send_test_email("recipient@example.com")

            self.assertTrue(ok)
            self.assertEqual(email_service.get_last_email_provider(), "sendgrid")

    def test_resend_override_falls_back_to_smtp_on_403(self):
        with (
            patch.object(email_service, "RESEND_API_KEY", "re_test"),
            patch.object(email_service, "RESEND_FROM", "Encore <noreply@encore.test>"),
            patch.object(email_service, "SMTP_HOST", "smtp.example.com"),
            patch.object(email_service, "SMTP_USER", "user@example.com"),
            patch.object(email_service, "SMTP_PASSWORD", "app-pass"),
        ):
            fake_resp = MagicMock(status_code=403, text="domain not verified")
            fake_client = MagicMock()
            fake_client.__enter__.return_value = fake_client
            fake_client.__exit__.return_value = False
            fake_client.post.return_value = fake_resp

            with (
                patch.object(email_service.httpx, "Client", return_value=fake_client),
                patch.object(email_service, "_send_via_smtp", return_value=(True, "")) as smtp_mock,
            ):
                ok = email_service.send_test_email("recipient@example.com")

            self.assertTrue(ok)
            self.assertEqual(email_service.get_last_email_provider(), "smtp")
            sent_json = fake_client.post.call_args.kwargs["json"]
            self.assertEqual(sent_json["from"], "Encore <noreply@encore.test>")
            smtp_mock.assert_called_once()

    def test_smtp_fast_fail_reports_blocked_ports_hint(self):
        with (
            patch.object(email_service, "SMTP_HOST", "smtp.gmail.com"),
            patch.object(email_service, "SMTP_PORT", 587),
            patch.object(email_service, "SMTP_USER", "davemode96@gmail.com"),
            patch.object(email_service, "SMTP_PASSWORD", "secret"),
            patch.object(email_service.smtplib, "SMTP", side_effect=TimeoutError("timed out")),
            patch.object(email_service.smtplib, "SMTP_SSL", side_effect=ConnectionRefusedError("refused")),
        ):
            ok = email_service.send_test_email("recipient@example.com")

        self.assertFalse(ok)
        err = email_service.get_last_email_error()
        self.assertIn("BREVO_API_KEY", err)
        self.assertIn("RESEND_API_KEY", err)
        self.assertIn("SENDGRID_API_KEY", err)

    async def test_auth_email_routes_return_502_on_delivery_failure(self):
        with (
            patch.object(email_service, "SMTP_HOST", "smtp.gmail.com"),
            patch.object(email_service, "SMTP_USER", "davemode96@gmail.com"),
            patch.object(email_service, "SMTP_PASSWORD", "secret"),
            patch.object(auth_routes, "send_email_login_code", return_value=False),
            patch.object(auth_routes, "send_magic_login_link_email", return_value=False),
            patch.object(auth_routes, "send_account_deactivation_code", return_value=False),
            patch.object(auth_routes, "get_last_email_error", return_value="Outbound SMTP blocked"),
        ):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                r1 = await client.post("/api/auth/email/request-code", json={"email": "target@example.com"})
                self.assertEqual(r1.status_code, 502)
                self.assertIn("Outbound SMTP blocked", r1.json()["detail"])

                r2 = await client.post("/api/auth/email/magic-link", json={"email": "target@example.com"})
                self.assertEqual(r2.status_code, 502)
                self.assertIn("Outbound SMTP blocked", r2.json()["detail"])

                signin = await client.post(
                    "/api/auth/signin",
                    json={"email": "target@example.com", "password": "StrongPass123!"},
                )
                token = signin.json()["accessToken"]
                r3 = await client.post(
                    "/api/auth/account/deactivate/request-code",
                    json={"reason": "Testing"},
                    headers={"Authorization": f"Bearer {token}"},
                )
                self.assertEqual(r3.status_code, 502)
                self.assertIn("Outbound SMTP blocked", r3.json()["detail"])

    def test_resend_403_sandbox_reports_clear_testing_mode_message(self):
        with patch.object(email_service, "RESEND_API_KEY", "re_test_sandbox"):
            fake_resp = MagicMock(
                status_code=403,
                text="You can only send testing emails to your own email address (owner@example.com).",
            )
            fake_client = MagicMock()
            fake_client.__enter__.return_value = fake_client
            fake_client.__exit__.return_value = False
            fake_client.post.return_value = fake_resp

            with patch.object(email_service.httpx, "Client", return_value=fake_client):
                ok = email_service.send_test_email("otheruser@example.com")

            self.assertFalse(ok)
            err = email_service.get_last_email_error()
            self.assertIn("testing mode", err)
            self.assertIn("BREVO_API_KEY", err)

    def test_https_email_retries_once_on_429(self):
        for provider_attr, key_val, ok_status in (
            ("RESEND_API_KEY", "re_test_429", 200),
            ("BREVO_API_KEY", "xkeysib_test_429", 201),
        ):
            with self.subTest(provider=provider_attr):
                with patch.object(email_service, provider_attr, key_val):
                    resp_429 = MagicMock(status_code=429, text="rate limit", headers={"retry-after": "1.2"})
                    resp_ok = MagicMock(status_code=ok_status, text='{"id":"ok"}', headers={})
                    fake_client = MagicMock()
                    fake_client.__enter__.return_value = fake_client
                    fake_client.__exit__.return_value = False
                    fake_client.post.side_effect = [resp_429, resp_ok]

                    with (
                        patch.object(email_service.httpx, "Client", return_value=fake_client),
                        patch.object(email_service.time, "sleep") as sleep_mock,
                    ):
                        ok = email_service.send_test_email("recipient@example.com")

                    self.assertTrue(ok)
                    self.assertEqual(fake_client.post.call_count, 2)
                    sleep_mock.assert_called_once()


if __name__ == "__main__":
    unittest.main()
