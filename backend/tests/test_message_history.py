import asyncio
import tempfile
import threading
import unittest
from contextlib import ExitStack
from unittest.mock import patch

import httpx
from fastapi import FastAPI

from app import storage
from app.dependencies import get_user_id
from app.routes import messages


class MessageHistoryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        directory = self.stack.enter_context(tempfile.TemporaryDirectory())
        self.stack.enter_context(patch.object(storage, "DATA_DIR", directory))
        self.stack.enter_context(patch.object(storage, "UPLOAD_DIR", directory))
        self.stack.enter_context(patch.object(messages, "_HISTORY_TIMEOUT_SECONDS", 0.05))
        self.app = FastAPI()
        self.app.include_router(messages.router, prefix="/api/messages")
        self.app.dependency_overrides[get_user_id] = lambda: "user_test"

    def saved(self, message_id, thread="proj_test", user="user_test", at=1, role="you"):
        return {
            "id": message_id, "threadId": thread, "userId": user,
            "role": role, "text": message_id, "createdAt": at,
        }

    async def test_slow_database_restores_saved_project_chat_and_keeps_users_isolated(self):
        storage.save_message(self.saved("my-message"))
        storage.save_message(self.saved("other-users-message", user="other_user"))
        storage.save_message(self.saved("other-project-message", thread="proj_other"))
        release = threading.Event()

        def slow_history(**kwargs):
            release.wait(5)
            return []

        with patch.object(messages.minds, "get_chat_history", side_effect=slow_history):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                try:
                    response = await asyncio.wait_for(client.get("/api/messages/proj_test"), timeout=0.5)
                finally:
                    release.set()
                self.assertEqual(response.status_code, 200)
                self.assertEqual([row["id"] for row in response.json()], ["my-message"])

    async def test_unavailable_database_without_local_history_returns_retryable_error(self):
        storage.save_message(self.saved("other-users-message", user="other_user"))
        release = threading.Event()

        def slow_history(**kwargs):
            release.wait(5)
            return []

        with patch.object(messages.minds, "get_chat_history", side_effect=slow_history):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                try:
                    response = await asyncio.wait_for(client.get("/api/messages/proj_test"), timeout=0.5)
                finally:
                    release.set()
                self.assertEqual(response.status_code, 503)
                self.assertIn("Chat history is temporarily unavailable", response.json()["detail"])

    async def test_reload_merges_database_history_with_latest_local_messages_once(self):
        old = self.saved("old-message", at=1)
        latest = self.saved("latest-message", at=3, role="mind")
        storage.save_message(old)
        storage.save_message(latest)
        remote = [old, self.saved("remote-message", at=2), self.saved("private-message", user="other_user")]
        with patch.object(messages.minds, "get_chat_history", return_value=remote):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                first = await client.get("/api/messages/proj_test")
                refreshed = await client.get("/api/messages/proj_test")
        self.assertEqual(first.json(), refreshed.json())
        self.assertEqual([row["id"] for row in refreshed.json()], ["old-message", "remote-message", "latest-message"])

    async def test_database_only_history_survives_loss_of_local_files(self):
        with patch.object(messages.minds, "get_chat_history", return_value=[self.saved("remote-message")]):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                response = await client.get("/api/messages/proj_test")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()[0]["id"], "remote-message")


if __name__ == "__main__":
    unittest.main()
