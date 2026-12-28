import json
import os
import tempfile
import unittest
from contextlib import ExitStack
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import db as db_module
from app import main as main_module
from app.models.user import Base, PasskeyCredential, User
from app.routes import admin as admin_routes
from app.routes import auth as auth_routes
from app.services import email as email_service
from app.services import ephemeral_store, passkeys
from app.services import sessions as sessions_service


class LoadBalancingReadinessTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)

        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)

        db_path = os.path.join(self.tmpdir.name, "lb_test.db")
        self.engine = create_engine(
            f"sqlite:///{db_path}",
            connect_args={"check_same_thread": False},
        )
        self.addCleanup(self.engine.dispose)

        Base.metadata.create_all(bind=self.engine)
        self.TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)

        stack.enter_context(patch.object(db_module, "engine", self.engine))
        stack.enter_context(patch.object(db_module, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(sessions_service, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(auth_routes, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(admin_routes, "SessionLocal", self.TestingSessionLocal))
        stack.enter_context(patch.object(passkeys, "_PASSKEYS_PATH", os.path.join(self.tmpdir.name, "passkeys.json")))
        stack.enter_context(patch.object(sessions_service, "validate_session", return_value=(True, "")))
        stack.enter_context(patch.object(sessions_service, "touch_session", return_value=None))
        stack.enter_context(patch.object(email_service, "EMAIL_DEBUG_LOG_CODES", True))
        stack.enter_context(patch.object(auth_routes, "send_email_login_code", return_value=True))
        stack.enter_context(patch.object(auth_routes, "send_magic_login_link_email", return_value=True))
        stack.enter_context(patch.object(email_service, "send_admin_stepup_code", return_value=True))

        self.app = FastAPI()
        self.app.include_router(auth_routes.router, prefix="/api/auth")
        self.app.include_router(admin_routes.router, prefix="/api/admin")

        def override_get_db():
            db = self.TestingSessionLocal()
            try:
                yield db
            finally:
                db.close()

        self.app.dependency_overrides[db_module.get_db] = override_get_db

        with self.TestingSessionLocal() as db:
            user = User(
                id="usr_lb_admin",
                email="davemode96@gmail.com",
                name="Main Admin",
                role="superadmin",
                onboarded=True,
            )
            db.add(user)
            db.commit()

        self._clear_all_memory()

    def _clear_all_memory(self):
        auth_routes._EMAIL_LOGIN_CODES.clear()
        auth_routes._MAGIC_LINK_TOKENS.clear()
        auth_routes._DEACTIVATION_CODES.clear()
        auth_routes._DEACTIVATION_VERIFIED.clear()
        auth_routes._GITHUB_STATES.clear()
        auth_routes._GITHUB_HANDOFFS.clear()
        admin_routes._ADMIN_OTP_CODES.clear()
        with ephemeral_store._LOCK:
            ephemeral_store._MEM_FALLBACK.clear()

    async def test_ephemeral_auth_state_shared_across_instances(self):
        from app.services.security import create_access_token

        token = create_access_token("usr_lb_admin", session_id="sess_lb_1")

        # Instance A creates OTP, magic link, admin OTP, GitHub state, and passkey challenge
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://node-a") as client_a:
            r_otp = await client_a.post("/api/auth/email/request-code", json={"email": "davemode96@gmail.com"})
            self.assertEqual(r_otp.status_code, 200)
            email_code = auth_routes._EMAIL_LOGIN_CODES["davemode96@gmail.com"][0]

            r_magic = await client_a.post("/api/auth/email/magic-link", json={"email": "davemode96@gmail.com"})
            self.assertEqual(r_magic.status_code, 200)
            magic_token = next(iter(auth_routes._MAGIC_LINK_TOKENS.keys()))

            r_admin = await client_a.post(
                "/api/admin/auth/otp/request",
                headers={"Authorization": f"Bearer {token}"},
            )
            self.assertEqual(r_admin.status_code, 200)
            admin_code = admin_routes._ADMIN_OTP_CODES["usr_lb_admin"][0]

            ephemeral_store.put("github_state", "gh_state_1", {"returnPath": "/signup"}, 300)
            challenge = passkeys.issue_challenge("login")

        # Wipe every in-memory dict to simulate traffic routing to a completely separate Instance B
        self._clear_all_memory()

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://node-b") as client_b:
            v_otp = await client_b.post(
                "/api/auth/email/verify-code",
                json={"email": "davemode96@gmail.com", "code": email_code},
            )
            self.assertEqual(v_otp.status_code, 200)

            v_magic = await client_b.post(
                "/api/auth/email/magic-link/verify",
                json={"token": magic_token},
            )
            self.assertEqual(v_magic.status_code, 200)

            v_admin = await client_b.post(
                "/api/admin/auth/otp/verify",
                json={"code": admin_code},
                headers={"Authorization": f"Bearer {token}"},
            )
            self.assertEqual(v_admin.status_code, 200)
            self.assertTrue(v_admin.json()["verified"])

            gh = ephemeral_store.pop("github_state", "gh_state_1")
            self.assertEqual(gh, {"returnPath": "/signup"})
            self.assertIsNone(ephemeral_store.pop("github_state", "gh_state_1"))

            self.assertTrue(passkeys.consume_challenge(challenge, "login"))
            self.assertFalse(passkeys.consume_challenge(challenge, "login"))

    def test_passkey_db_persistence_and_legacy_migration(self):
        passkeys.save_passkey(
            user_id="usr_lb_admin",
            credential_id="cred_db_1",
            public_key="pub_1",
            device="Chrome on Windows",
            transports=["internal"],
        )
        # Ensure lookup succeeds from DB even with no JSON file on disk
        if os.path.exists(passkeys._PASSKEYS_PATH):
            os.remove(passkeys._PASSKEYS_PATH)

        found = passkeys.find_by_credential_id("cred_db_1")
        self.assertIsNotNone(found)
        self.assertEqual(found["userId"], "usr_lb_admin")
        self.assertEqual(len(passkeys.list_user_passkeys("usr_lb_admin")), 1)

        # Legacy migration inserts new rows without overwriting existing DB rows
        with open(passkeys._PASSKEYS_PATH, "w", encoding="utf-8") as fh:
            json.dump(
                [
                    {
                        "credentialId": "cred_db_1",
                        "userId": "usr_lb_admin",
                        "publicKey": "stale_pub",
                        "device": "Old Device",
                    },
                    {
                        "credentialId": "cred_mig_2",
                        "userId": "usr_lb_admin",
                        "publicKey": "pub_2",
                        "device": "Safari on iPhone",
                        "transports": ["hybrid"],
                    },
                ],
                fh,
            )

        migrated = passkeys.migrate_legacy_passkeys()
        self.assertEqual(migrated, 1)
        with self.TestingSessionLocal() as db:
            kept = db.query(PasskeyCredential).filter(PasskeyCredential.credential_id == "cred_db_1").first()
            added = db.query(PasskeyCredential).filter(PasskeyCredential.credential_id == "cred_mig_2").first()
            self.assertEqual(kept.public_key, "pub_1")
            self.assertIsNotNone(added)
            self.assertEqual(added.device, "Safari on iPhone")

    async def test_health_live_and_instance_header(self):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main_module.app),
            base_url="http://test",
        ) as client:
            live = await client.get("/api/health/live")
            self.assertEqual(live.status_code, 200)
            self.assertEqual(live.headers.get("cache-control"), "no-store")
            self.assertTrue(live.headers.get("x-encore-instance"))
            live_body = live.json()
            self.assertEqual(live_body["status"], "ok")
            self.assertEqual(live_body["instanceId"], live.headers.get("x-encore-instance"))
            self.assertIsInstance(live_body["workers"], int)

            health = await client.get("/api/health")
            self.assertEqual(health.status_code, 200)
            self.assertTrue(health.headers.get("x-encore-instance"))
            body = health.json()
            self.assertIn("instanceId", body)
            self.assertIn("workers", body)

    async def test_github_oauth_production_origin_redirect_and_next_preservation(self):
        from urllib.parse import parse_qs, urlparse
        from unittest.mock import MagicMock

        with (
            patch.object(auth_routes, "GITHUB_CLIENT_ID", "gh_prod_id"),
            patch.object(auth_routes, "GITHUB_CLIENT_SECRET", "gh_prod_secret"),
            patch.object(auth_routes, "GITHUB_REDIRECT_URI", "http://127.0.0.1:5000/api/auth/github/callback"),
            patch.object(auth_routes, "CORS_ORIGINS", ["https://encore-dun-eight.vercel.app"]),
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=self.app),
                base_url="http://test",
                follow_redirects=False,
            ) as client:
                start_res = await client.get(
                    "/api/auth/github/start",
                    params={"mode": "signin", "next": "/admin/invite?token=abc"},
                    headers={"Origin": "https://encore-dun-eight.vercel.app"},
                )
                self.assertEqual(start_res.status_code, 200)
                auth_url = start_res.json()["authUrl"]
                qs = parse_qs(urlparse(auth_url).query)
                self.assertEqual(
                    qs["redirect_uri"][0],
                    "https://encore-dun-eight.vercel.app/api/auth/github/callback",
                )
                state = qs["state"][0]

                token_resp = MagicMock()
                token_resp.json.return_value = {"access_token": "gh_tok_1"}
                profile_resp = MagicMock()
                profile_resp.json.return_value = {
                    "id": 999,
                    "email": "ghuser@example.com",
                    "name": "GH User",
                    "avatar_url": "https://avatars.githubusercontent.com/u/999",
                }
                fake_client = MagicMock()
                fake_client.__enter__.return_value = fake_client
                fake_client.__exit__.return_value = False
                fake_client.post.return_value = token_resp
                fake_client.get.return_value = profile_resp

                with patch.object(auth_routes.httpx, "Client", return_value=fake_client):
                    cb_res = await client.get(
                        "/api/auth/github/callback",
                        params={"code": "gh_code_1", "state": state},
                    )
                self.assertEqual(cb_res.status_code, 307)
                location = cb_res.headers["location"]
                self.assertTrue(location.startswith("https://encore-dun-eight.vercel.app/signin?"))
                loc_qs = parse_qs(urlparse(location).query)
                self.assertEqual(loc_qs["next"][0], "/admin/invite?token=abc")
                handoff_code = loc_qs["github_code"][0]

                # Exchange handoff code for session
                ex_res = await client.post("/api/auth/github/exchange", json={"code": handoff_code})
                self.assertEqual(ex_res.status_code, 200)
                self.assertEqual(ex_res.json()["user"]["email"], "ghuser@example.com")

                # Suspended user redirects cleanly instead of crashing with 403
                with self.TestingSessionLocal() as db:
                    u = db.query(User).filter(User.email == "ghuser@example.com").first()
                    u.suspended = True
                    db.commit()

                start2 = await client.get(
                    "/api/auth/github/start",
                    params={"mode": "signin"},
                    headers={"Origin": "https://encore-dun-eight.vercel.app"},
                )
                state2 = parse_qs(urlparse(start2.json()["authUrl"]).query)["state"][0]
                with patch.object(auth_routes.httpx, "Client", return_value=fake_client):
                    cb_susp = await client.get(
                        "/api/auth/github/callback",
                        params={"code": "gh_code_2", "state": state2},
                    )
                self.assertEqual(cb_susp.status_code, 307)
                self.assertEqual(
                    cb_susp.headers["location"],
                    "https://encore-dun-eight.vercel.app/signin?github_error=suspended",
                )


if __name__ == "__main__":
    unittest.main()
