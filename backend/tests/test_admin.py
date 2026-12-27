import os
import tempfile
import time
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import storage
from app.db import Base, get_db
from app.models.user import User
from app.routes import admin, auth
from app.services import email as email_service, sessions
from app.services.security import create_access_token


class AdminDashboardTests(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.db_path = os.path.join(self.tmpdir.name, "test_admin.db")
        self.engine = create_engine(
            f"sqlite:///{self.db_path}",
            connect_args={"check_same_thread": False},
        )
        self.addCleanup(self.engine.dispose)
        Base.metadata.create_all(bind=self.engine)
        self.TestSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=self.engine)

        self.app = FastAPI()
        self.app.include_router(auth.router, prefix="/api/auth")
        self.app.include_router(admin.router, prefix="/api/admin")

        def override_get_db():
            db = self.TestSessionLocal()
            try:
                yield db
            finally:
                db.close()

        self.app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(self.app)

        self.patches = [
            patch.object(admin, "SessionLocal", self.TestSessionLocal),
            patch.object(admin, "engine", self.engine),
            patch.object(auth, "SessionLocal", self.TestSessionLocal),
            patch.object(storage, "DATA_DIR", self.tmpdir.name),
            patch.object(storage, "UPLOAD_DIR", self.tmpdir.name),
            patch.object(admin, "DATA_DIR", self.tmpdir.name),
            patch.object(admin, "UPLOAD_DIR", self.tmpdir.name),
            patch.object(sessions, "validate_session", return_value=(True, "")),
            patch.object(sessions, "touch_session", return_value=None),
            patch.object(sessions, "revoke_all_sessions", return_value=None),
            patch.object(email_service, "EMAIL_DEBUG_LOG_CODES", True),
            patch.object(email_service, "send_admin_stepup_code", return_value=True),
            patch.object(email_service, "send_admin_invite_email", return_value=True),
        ]
        for p in self.patches:
            p.start()
            self.addCleanup(p.stop)

        admin._ADMIN_OTP_CODES.clear()

        with self.TestSessionLocal() as db:
            now_ms = int(time.time() * 1000)
            self.main_admin = User(
                id="usr_main",
                email="davemode96@gmail.com",
                name="Director Davre",
                role="superadmin",
                onboarded=True,
                created_at=now_ms,
            )
            self.creator = User(
                id="usr_creator",
                email="member@example.com",
                name="Creator Member",
                role="user",
                onboarded=True,
                created_at=now_ms,
            )
            self.other = User(
                id="usr_other",
                email="other@example.com",
                name="Other User",
                role="user",
                onboarded=True,
                created_at=now_ms,
            )
            db.add_all([self.main_admin, self.creator, self.other])
            db.commit()

        self.main_headers = {"Authorization": f"Bearer {create_access_token('usr_main')}"}
        self.creator_headers = {"Authorization": f"Bearer {create_access_token('usr_creator')}"}
        self.other_headers = {"Authorization": f"Bearer {create_access_token('usr_other')}"}

    def _step_up(self, base_headers: dict, user_id: str) -> dict:
        req = self.client.post("/api/admin/auth/otp/request", headers=base_headers)
        self.assertEqual(req.status_code, 200)
        code = admin._ADMIN_OTP_CODES[user_id][0]
        ver = self.client.post(
            "/api/admin/auth/otp/verify",
            headers=base_headers,
            json={"code": code},
        )
        self.assertEqual(ver.status_code, 200)
        token = ver.json()["adminToken"]
        return {**base_headers, "X-Admin-Token": token}

    def test_non_admin_denied(self):
        self.assertEqual(self.client.get("/api/admin/auth/status", headers=self.creator_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/admin/overview", headers=self.creator_headers).status_code, 403)

    def test_main_admin_stepup_and_all_pages(self):
        # Before step-up: status says unverified, overview requires step-up header
        status_res = self.client.get("/api/admin/auth/status", headers=self.main_headers)
        self.assertEqual(status_res.status_code, 200)
        self.assertFalse(status_res.json()["verified"])

        blocked = self.client.get("/api/admin/overview", headers=self.main_headers)
        self.assertEqual(blocked.status_code, 403)
        self.assertEqual(blocked.headers.get("x-admin-stepup-required"), "1")

        admin_headers = self._step_up(self.main_headers, "usr_main")
        for path in ("/overview", "/team", "/users", "/jobs", "/ai", "/storage", "/audit"):
            with self.subTest(path=path):
                res = self.client.get(f"/api/admin{path}", headers=admin_headers)
                self.assertEqual(res.status_code, 200)

    def test_invite_accept_and_remove_admin_lifecycle(self):
        main_verified = self._step_up(self.main_headers, "usr_main")

        # Main admin invites creator
        with patch.object(email_service, "resend_configured", return_value=False), patch.object(
            email_service, "smtp_configured", return_value=False
        ):
            inv_res = self.client.post(
                "/api/admin/team/invite",
                headers=main_verified,
                json={"email": "member@example.com"},
            )
        self.assertEqual(inv_res.status_code, 200)
        invite_url = inv_res.json()["inviteUrl"]
        raw_token = invite_url.split("token=")[1]

        # Inspect works publicly
        insp = self.client.get(f"/api/admin/invites/inspect?token={raw_token}")
        self.assertEqual(insp.status_code, 200)
        self.assertTrue(insp.json()["valid"])
        self.assertEqual(insp.json()["email"], "member@example.com")

        # Wrong signed-in user cannot accept
        wrong = self.client.post(
            "/api/admin/invites/respond",
            headers=self.other_headers,
            json={"token": raw_token, "decision": "accept"},
        )
        self.assertEqual(wrong.status_code, 403)

        # Invited user accepts
        acc = self.client.post(
            "/api/admin/invites/respond",
            headers=self.creator_headers,
            json={"token": raw_token, "decision": "accept"},
        )
        self.assertEqual(acc.status_code, 200)
        self.assertEqual(acc.json()["role"], "admin")

        # Delegated admin can step up and view overview, but CANNOT remove main admin
        creator_verified = self._step_up(self.creator_headers, "usr_creator")
        self.assertEqual(self.client.get("/api/admin/overview", headers=creator_verified).status_code, 200)
        self.assertEqual(self.client.delete("/api/admin/team/usr_main", headers=creator_verified).status_code, 403)

        # Main admin cannot remove self
        self.assertEqual(self.client.delete("/api/admin/team/usr_main", headers=main_verified).status_code, 400)

        # Main admin removes delegated admin -> immediate loss of access
        rem = self.client.delete("/api/admin/team/usr_creator", headers=main_verified)
        self.assertEqual(rem.status_code, 200)
        self.assertEqual(self.client.get("/api/admin/overview", headers=creator_verified).status_code, 403)

    def test_invite_reject_cannot_be_reused(self):
        main_verified = self._step_up(self.main_headers, "usr_main")
        with patch.object(email_service, "resend_configured", return_value=False), patch.object(
            email_service, "smtp_configured", return_value=False
        ):
            inv_res = self.client.post(
                "/api/admin/team/invite",
                headers=main_verified,
                json={"email": "other@example.com"},
            )
        raw_token = inv_res.json()["inviteUrl"].split("token=")[1]
        rej = self.client.post(
            "/api/admin/invites/respond",
            json={"token": raw_token, "decision": "reject"},
        )
        self.assertEqual(rej.status_code, 200)
        self.assertEqual(rej.json()["status"], "rejected")

        reuse = self.client.post(
            "/api/admin/invites/respond",
            headers=self.other_headers,
            json={"token": raw_token, "decision": "accept"},
        )
        self.assertEqual(reuse.status_code, 409)

    def test_suspend_blocks_user_and_protects_main_admin(self):
        main_verified = self._step_up(self.main_headers, "usr_main")
        self.assertEqual(
            self.client.post(
                "/api/admin/users/usr_main/suspend",
                headers=main_verified,
                json={"suspended": True},
            ).status_code,
            400,
        )
        sus = self.client.post(
            "/api/admin/users/usr_other/suspend",
            headers=main_verified,
            json={"suspended": True, "reason": "Abuse"},
        )
        self.assertEqual(sus.status_code, 200)
        self.assertTrue(sus.json()["suspended"])

        sess = self.client.get("/api/auth/session", headers=self.other_headers)
        self.assertEqual(sess.status_code, 403)


if __name__ == "__main__":
    unittest.main()
