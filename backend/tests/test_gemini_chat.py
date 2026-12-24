import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.dependencies import get_user_id
from app.routes import messages
from app.services import gemini


class ChatRecoveryTests(unittest.TestCase):
    def setUp(self):
        gemini.clear_last_error()
        self.url = (
            "https://generativelanguage.googleapis.com/v1beta/"
            f"models/{gemini.GEMINI_MODEL_TEXT}:generateContent"
        )

    def response(self, status=200):
        payload = (
            {"candidates": [{"content": {"parts": [{"text": "Happy new month!"}]}}]}
            if status == 200 else {"error": {"message": "Provider rejected request"}}
        )
        return httpx.Response(status, request=httpx.Request("POST", self.url), json=payload)

    def test_timeout_recovers_and_clears_error(self):
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", side_effect=[httpx.ReadTimeout(""), self.response()]) as post,
            patch.object(gemini, "_sleep_before_retry") as backoff,
        ):
            reply = gemini.generate_text("happy new month")
        self.assertEqual(reply, "Happy new month!")
        self.assertEqual(post.call_count, 2)
        self.assertEqual(post.call_args_list[0].kwargs["json"], post.call_args_list[1].kwargs["json"])
        backoff.assert_called_once_with(0)
        self.assertIsNone(gemini.last_error())

    def test_temporary_provider_error_recovers(self):
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", side_effect=[self.response(503), self.response()]) as post,
            patch.object(gemini, "_sleep_before_retry"),
        ):
            self.assertEqual(gemini.generate_text("hello"), "Happy new month!")
        self.assertEqual(post.call_count, 2)
        self.assertIsNone(gemini.last_error())

    def test_persistent_timeouts_stop_after_three_attempts(self):
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", side_effect=httpx.ReadTimeout("")) as post,
            patch.object(gemini, "_sleep_before_retry") as backoff,
        ):
            self.assertIsNone(gemini.generate_text("hello"))
        self.assertEqual(post.call_count, 3)
        self.assertEqual(backoff.call_count, 2)
        self.assertEqual(gemini.last_error()["errorType"], "timeout")

    def test_authentication_and_quota_errors_are_not_retried(self):
        for status in (400, 401, 403, 404, 429):
            with (
                self.subTest(status=status),
                patch.object(gemini, "available", return_value=True),
                patch.object(gemini.httpx, "post", return_value=self.response(status)) as post,
                patch.object(gemini, "_sleep_before_retry") as backoff,
            ):
                self.assertIsNone(gemini.generate_text("hello"))
                post.assert_called_once()
                backoff.assert_not_called()

    def test_expired_recovery_budget_does_not_send_another_request(self):
        with (
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.time, "monotonic", side_effect=[0.0, 121.0]),
            patch.object(gemini.httpx, "post") as post,
        ):
            self.assertIsNone(gemini.generate_text("hello"))
        post.assert_not_called()
        self.assertEqual(gemini.last_error()["errorType"], "timeout")

    def test_chat_recovery_saves_creator_message_only_once(self):
        app = FastAPI()
        app.include_router(messages.router, prefix="/api/messages")
        app.dependency_overrides[get_user_id] = lambda: "user_test"

        def saved(**values):
            return {"id": "msg_test", "createdAt": 1, **values}

        with (
            patch.object(messages.minds, "save_chat_message", side_effect=saved) as save,
            patch.object(messages.storage, "save_message") as store,
            patch.object(messages.minds, "get_persistent_memories", return_value=[]),
            patch.object(messages, "_merged_history", return_value=[]),
            patch.object(messages, "_video_for_thread", return_value="vid_test"),
            patch.object(messages, "_latest_check", return_value=None),
            patch.object(messages, "_editor_context", return_value="No video imported."),
            patch.object(gemini, "available", return_value=True),
            patch.object(gemini.httpx, "post", side_effect=[httpx.ReadTimeout(""), self.response()]),
            patch.object(gemini, "_sleep_before_retry"),
        ):
            response = TestClient(app).post(
                "/api/messages", json={"threadId": "proj_test", "text": "happy new month"},
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["text"], "Happy new month!")
        self.assertEqual([call.kwargs["role"] for call in save.call_args_list], ["you", "mind"])
        self.assertEqual(store.call_count, 2)


if __name__ == "__main__":
    unittest.main()
