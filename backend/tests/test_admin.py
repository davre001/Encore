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
from app.services import editorial_dna, email as email_service, sessions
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

        self.dna_json_path = os.path.join(self.tmpdir.name, "editorial_dna_overrides.json")
        self.patches = [
            patch.object(admin, "SessionLocal", self.TestSessionLocal),
            patch.object(admin, "engine", self.engine),
            patch.object(auth, "SessionLocal", self.TestSessionLocal),
            patch.object(editorial_dna, "_OVERRIDES_JSON", self.dna_json_path),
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

        editorial_dna.clear_cache()
        self.addCleanup(editorial_dna.clear_cache)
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
            self.editor = User(
                id="usr_editor",
                email="editor@example.com",
                name="Editor Member",
                role="user",
                onboarded=True,
                created_at=now_ms,
            )
            self.viewer = User(
                id="usr_viewer",
                email="viewer@example.com",
                name="Viewer Member",
                role="user",
                onboarded=True,
                created_at=now_ms,
            )
            db.add_all([self.main_admin, self.editor, self.viewer])
            db.commit()

        self.main_headers = {"Authorization": f"Bearer {create_access_token('usr_main')}"}
        self.editor_headers = {"Authorization": f"Bearer {create_access_token('usr_editor')}"}
        self.viewer_headers = {"Authorization": f"Bearer {create_access_token('usr_viewer')}"}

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
        return {**base_headers, "X-Admin-Token": ver.json()["adminToken"]}

    def _invite_and_accept(self, main_verified: dict, email: str, role: str, user_headers: dict) -> str:
        with patch.object(email_service, "send_admin_invite_email", return_value=False):
            inv_res = self.client.post(
                "/api/admin/team/invite",
                headers=main_verified,
                json={"email": email, "role": role},
            )
        self.assertEqual(inv_res.status_code, 200)
        self.assertFalse(inv_res.json()["emailSent"])
        self.assertIn("inviteUrl", inv_res.json())
        self.assertEqual(inv_res.json()["invite"]["role"], role)
        raw_token = inv_res.json()["inviteUrl"].split("token=")[1]
        acc = self.client.post(
            "/api/admin/invites/respond",
            headers=user_headers,
            json={"token": raw_token, "decision": "accept"},
        )
        self.assertEqual(acc.status_code, 200)
        self.assertEqual(acc.json()["role"], role)
        return raw_token

    def test_otp_delivery_failure_returns_502(self):
        with patch.object(email_service, "send_admin_stepup_code", return_value=False), patch.object(
            email_service, "get_last_email_error", return_value="SMTP timeout"
        ):
            res = self.client.post("/api/admin/auth/otp/request", headers=self.main_headers)
        self.assertEqual(res.status_code, 502)
        self.assertIn("SMTP timeout", res.json()["detail"])

    def test_non_admin_denied(self):
        self.assertEqual(self.client.get("/api/admin/auth/status", headers=self.editor_headers).status_code, 403)
        self.assertEqual(self.client.get("/api/admin/overview", headers=self.editor_headers).status_code, 403)

    def test_main_admin_stepup_and_all_pages(self):
        status_res = self.client.get("/api/admin/auth/status", headers=self.main_headers)
        self.assertEqual(status_res.status_code, 200)
        self.assertFalse(status_res.json()["verified"])
        self.assertEqual(status_res.json()["role"], "superadmin")
        self.assertTrue(status_res.json()["permissions"]["canManageAdmins"])

        blocked = self.client.get("/api/admin/overview", headers=self.main_headers)
        self.assertEqual(blocked.status_code, 403)
        self.assertEqual(blocked.headers.get("x-admin-stepup-required"), "1")

        admin_headers = self._step_up(self.main_headers, "usr_main")
        for path in ("/overview", "/team", "/users", "/jobs", "/ai", "/storage", "/audit"):
            with self.subTest(path=path):
                res = self.client.get(f"/api/admin{path}", headers=admin_headers)
                self.assertEqual(res.status_code, 200)

    def test_editor_viewer_rbac_and_live_dna_sync(self):
        main_verified = self._step_up(self.main_headers, "usr_main")
        self._invite_and_accept(main_verified, "editor@example.com", "editor", self.editor_headers)
        self._invite_and_accept(main_verified, "viewer@example.com", "viewer", self.viewer_headers)

        editor_verified = self._step_up(self.editor_headers, "usr_editor")
        viewer_verified = self._step_up(self.viewer_headers, "usr_viewer")

        # Viewer permissions: read-only on overview/jobs/ai/storage
        for path in ("/overview", "/jobs", "/ai", "/storage"):
            self.assertEqual(self.client.get(f"/api/admin{path}", headers=viewer_verified).status_code, 200)
        for path in ("/team", "/users", "/audit"):
            self.assertEqual(self.client.get(f"/api/admin{path}", headers=viewer_verified).status_code, 403)
        self.assertEqual(
            self.client.put(
                "/api/admin/ai/dna/moments",
                headers=viewer_verified,
                json={"content": "Viewer should never be allowed to edit this prompt text."},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/admin/storage/cleanup",
                headers=viewer_verified,
                json={"target": "proxies"},
            ).status_code,
            403,
        )

        # Editor permissions: can read users, clear jobs, edit & reset Editorial DNA
        self.assertEqual(self.client.get("/api/admin/users", headers=editor_verified).status_code, 200)
        self.assertEqual(self.client.get("/api/admin/team", headers=editor_verified).status_code, 403)
        self.assertEqual(self.client.get("/api/admin/audit", headers=editor_verified).status_code, 403)
        self.assertEqual(
            self.client.post(
                "/api/admin/users/usr_viewer/suspend",
                headers=editor_verified,
                json={"suspended": True},
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/admin/storage/cleanup",
                headers=editor_verified,
                json={"target": "orphans"},
            ).status_code,
            403,
        )

        # Live DNA prompt edit & sync
        custom_prompt = "Custom Editorial DNA test rule: prioritize crisp storytelling and tight trims."
        with patch.object(editorial_dna, "DATA_DIR", self.tmpdir.name):
            upd = self.client.put(
                "/api/admin/ai/dna/moments",
                headers=editor_verified,
                json={"content": custom_prompt},
            )
        self.assertEqual(upd.status_code, 200)
        self.assertTrue(upd.json()["editorialDnaMeta"]["moments"]["isCustom"])
        self.assertIn(custom_prompt, editorial_dna.system_instruction_for("moments"))

        # Reset restores default
        rst = self.client.delete("/api/admin/ai/dna/moments", headers=editor_verified)
        self.assertEqual(rst.status_code, 200)
        self.assertFalse(rst.json()["editorialDnaMeta"]["moments"]["isCustom"])
        self.assertNotIn(custom_prompt, editorial_dna.system_instruction_for("moments"))

        # Super admin can change delegated admin's role and remove them
        ch = self.client.patch(
            "/api/admin/team/usr_editor/role",
            headers=main_verified,
            json={"role": "viewer"},
        )
        self.assertEqual(ch.status_code, 200)
        self.assertEqual(ch.json()["role"], "viewer")
        self.assertEqual(self.client.get("/api/admin/users", headers=editor_verified).status_code, 403)

        rem = self.client.delete("/api/admin/team/usr_editor", headers=main_verified)
        self.assertEqual(rem.status_code, 200)
        self.assertEqual(self.client.get("/api/admin/overview", headers=editor_verified).status_code, 403)

    def test_invite_wrong_user_and_reject_cannot_be_reused(self):
        main_verified = self._step_up(self.main_headers, "usr_main")
        with patch.object(email_service, "send_admin_invite_email", return_value=False):
            inv_res = self.client.post(
                "/api/admin/team/invite",
                headers=main_verified,
                json={"email": "viewer@example.com", "role": "viewer"},
            )
        raw_token = inv_res.json()["inviteUrl"].split("token=")[1]
        wrong = self.client.post(
            "/api/admin/invites/respond",
            headers=self.editor_headers,
            json={"token": raw_token, "decision": "accept"},
        )
        self.assertEqual(wrong.status_code, 403)

        rej = self.client.post(
            "/api/admin/invites/respond",
            json={"token": raw_token, "decision": "reject"},
        )
        self.assertEqual(rej.status_code, 200)
        reuse = self.client.post(
            "/api/admin/invites/respond",
            headers=self.viewer_headers,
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
            "/api/admin/users/usr_viewer/suspend",
            headers=main_verified,
            json={"suspended": True, "reason": "Abuse"},
        )
        self.assertEqual(sus.status_code, 200)
        self.assertEqual(self.client.get("/api/auth/session", headers=self.viewer_headers).status_code, 403)

    def test_storage_and_overview_include_database_bytes_on_empty_disk(self):
        main_verified = self._step_up(self.main_headers, "usr_main")
        empty_uploads = os.path.join(self.tmpdir.name, "empty_uploads")
        empty_data = os.path.join(self.tmpdir.name, "empty_data")
        os.makedirs(empty_uploads, exist_ok=True)
        os.makedirs(empty_data, exist_ok=True)

        with (
            patch.object(admin, "UPLOAD_DIR", empty_uploads),
            patch.object(admin, "DATA_DIR", empty_data),
            patch.dict(os.environ, {"RENDER": "true"}, clear=False),
        ):
            st_res = self.client.get("/api/admin/storage", headers=main_verified)
            self.assertEqual(st_res.status_code, 200)
            st = st_res.json()
            self.assertGreater(st["databaseBytes"], 0)
            self.assertGreaterEqual(st["totalBytes"], st["databaseBytes"])
            self.assertEqual(st["databaseDialect"], "sqlite")
            self.assertTrue(st["ephemeralDisk"])
            self.assertIn("projects", st["dbCounts"])
            self.assertIn("videos", st["dbCounts"])

            ov_res = self.client.get("/api/admin/overview", headers=main_verified)
            self.assertEqual(ov_res.status_code, 200)
            self.assertGreater(ov_res.json()["totals"]["storageBytes"], 0)


if __name__ == "__main__":
    unittest.main()
