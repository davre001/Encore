import tempfile
import unittest
from contextlib import ExitStack
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import storage
from app.dependencies import get_user_id
from app.models.user import Base, Project, User
from app.routes import analytics as analytics_routes
from app.services import email as email_service


class MidDiagnosisTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.temp_dir = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False})
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.stack.enter_context(patch.object(analytics_routes, "SessionLocal", self.Session))
        self.stack.enter_context(patch.object(analytics_routes, "_DIAGNOSIS_CACHE_PATH", f"{self.temp_dir}/cache.json"))
        self.stack.enter_context(patch.object(storage, "DATA_DIR", self.temp_dir))
        self.stack.enter_context(patch.object(storage, "UPLOAD_DIR", self.temp_dir))

        with self.Session() as db:
            db.add(User(id="user_mid", email="mid@example.com", name="Mid User"))
            db.add(
                Project(
                    id="proj_mid",
                    user_id="user_mid",
                    name="Steady Clip",
                    status="checked",
                    verdict="mid",
                    views=120,
                    post_id="post_mid_1",
                    post_url="https://youtube.com/shorts/post_mid_1",
                )
            )
            db.commit()

        self.app = FastAPI()
        self.app.include_router(analytics_routes.router, prefix="/api/analytics")
        self.app.dependency_overrides[get_user_id] = lambda: "user_mid"

    async def test_mid_diagnosis_passes_mid_verdict_to_gemini(self):
        captured = {}

        def fake_diagnose(**kwargs):
            captured.update(kwargs)
            return {
                "reasons": ["The intro lingered before the main point."],
                "suggestions": ["Open directly on the punchline."],
                "ai_improvements": [],
                "watched_video": False,
            }

        with (
            patch.object(analytics_routes.youtube, "batch_stats", return_value={}),
            patch.object(analytics_routes.gemini, "diagnose_flop", side_effect=fake_diagnose),
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=self.app),
                base_url="http://test",
            ) as client:
                res = await client.post("/api/analytics/diagnose/proj_mid")

        self.assertEqual(res.status_code, 200)
        self.assertEqual(captured["verdict"], "mid")
        body = res.json()
        self.assertEqual(body["reasons"], ["The intro lingered before the main point."])
        self.assertEqual(body["suggestions"], ["Open directly on the punchline."])

    async def test_mid_diagnosis_fallback_returns_reasons_and_solutions(self):
        with (
            patch.object(analytics_routes.youtube, "batch_stats", return_value={}),
            patch.object(analytics_routes.gemini, "diagnose_flop", return_value=None),
        ):
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=self.app),
                base_url="http://test",
            ) as client:
                res = await client.post("/api/analytics/diagnose/proj_mid")

        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertTrue(len(body["reasons"]) >= 2)
        self.assertTrue(len(body["suggestions"]) >= 2)
        self.assertIn("middle", body["reasons"][0].lower())

    def test_mid_review_email_includes_both_sections(self):
        sent = {}

        def fake_send(to_email, subject, text_body, html_body):
            sent["text"] = text_body
            sent["html"] = html_body
            return True

        with patch.object(email_service, "_send_email", side_effect=fake_send):
            ok = email_service.send_performance_review_email(
                to_email="creator@example.com",
                title="Steady Clip",
                post_url="https://youtube.com/shorts/abc",
                views=120,
                likes=10,
                comments=2,
                median=100,
                verdict="mid",
                window_hours=24,
                reasons=["The opening line took 3 seconds to land."],
                suggestions=["Trim the pause before the first spoken word."],
            )

        self.assertTrue(ok)
        self.assertIn("What went wrong:", sent["text"])
        self.assertIn("Possible solutions:", sent["text"])
        self.assertIn("The opening line took 3 seconds to land.", sent["text"])
        self.assertIn("Trim the pause before the first spoken word.", sent["text"])
        self.assertIn("What went wrong", sent["html"])
        self.assertIn("Possible solutions", sent["html"])


if __name__ == "__main__":
    unittest.main()
