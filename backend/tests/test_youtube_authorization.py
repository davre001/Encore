import tempfile
import unittest
from contextlib import ExitStack
from unittest.mock import MagicMock, patch

import httpx
from fastapi import FastAPI
from google.auth.exceptions import RefreshError

from app import storage
from app.dependencies import get_user_id
from app.routes import posts, youtube as youtube_routes
from app.services import youtube


class YouTubeAuthorizationTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        directory = stack.enter_context(tempfile.TemporaryDirectory())
        stack.enter_context(patch.object(storage, "DATA_DIR", directory))
        stack.enter_context(patch.object(storage, "UPLOAD_DIR", directory))
        stack.enter_context(patch.object(youtube, "YOUTUBE_CLIENT_ID", "test-client"))
        stack.enter_context(patch.object(youtube, "YOUTUBE_CLIENT_SECRET", "test-secret"))
        stack.enter_context(patch.object(youtube, "YOUTUBE_REFRESH_TOKEN", ""))
        stack.enter_context(patch.object(youtube.os.path, "exists", return_value=True))
        stack.enter_context(patch.object(youtube, "MediaFileUpload"))
        stack.enter_context(patch.object(posts, "_upload_path_for_clip", return_value="test.mp4"))
        self.build = stack.enter_context(patch.object(youtube, "build"))
        self.credentials = stack.enter_context(patch.object(youtube, "Credentials"))
        self.sleep = stack.enter_context(patch.object(youtube.time, "sleep"))
        storage.save_youtube_connection("user_test", {"refreshToken": "expired-token"})
        storage.save_youtube_connection("other_user", {"refreshToken": "valid-token"})
        storage.save_clip({"id": "clip_auth_test", "videoId": "vid_test", "userId": "user_test"})
        self.app = FastAPI()
        self.app.include_router(posts.router, prefix="/api/posts")
        self.app.include_router(youtube_routes.router, prefix="/api/youtube")
        self.app.dependency_overrides[get_user_id] = lambda: "user_test"

    def reject_token(self):
        self.credentials.return_value.refresh.side_effect = RefreshError(
            "invalid_grant: Bad Request", {"error": "invalid_grant", "error_description": "Bad Request"}
        )

    async def test_failed_job_instructs_reconnect_without_uploading_or_marking_posted(self):
        self.reject_token()
        with patch.object(storage, "update_clip") as update_clip, patch.object(storage, "save_post") as save_post:
            posts._publish_worker("clip_auth_test", "user_test")
            update_clip.assert_not_called()
            save_post.assert_not_called()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
            job = (await client.get("/api/posts/clip_auth_test/job")).json()
            self.assertTrue(job["done"])
            self.assertEqual(job["stage"], "error")
            self.assertEqual(job["status"], 409)
            self.assertIn("Reconnect your YouTube channel in Settings", job["message"])
            self.assertFalse((await client.get("/api/youtube/status")).json()["connected"])
            retry = await client.post("/api/posts/clip_auth_test")
            self.assertEqual(retry.status_code, 409)
            self.assertIn("Connect a YouTube channel in Settings", retry.json()["detail"])
        self.assertFalse(storage.get_clip("clip_auth_test").get("posted", False))
        self.assertTrue(youtube_routes._status("other_user").connected)
        self.build.assert_not_called()
        self.sleep.assert_not_called()

    async def test_direct_publish_returns_reconnect_as_conflict(self):
        self.reject_token()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
            response = await client.post("/api/posts/clip_auth_test")
        self.assertEqual(response.status_code, 409)
        self.assertIn("Reconnect your YouTube channel in Settings", response.json()["detail"])
        self.build.assert_not_called()

    def test_temporary_or_configuration_refresh_errors_keep_connection(self):
        for error, retryable in (("temporarily_unavailable", True), ("invalid_client", False), ("invalid_grant", True)):
            with self.subTest(error=error, retryable=retryable):
                failure = RefreshError(f"{error}: refresh failed", {"error": error}, retryable=retryable)
                self.credentials.return_value.refresh.side_effect = failure
                with self.assertRaises(RefreshError) as caught:
                    youtube.publish({}, "test.mp4", "user_test")
                self.assertIs(caught.exception, failure)
                self.assertIsNotNone(storage.get_youtube_connection("user_test"))
        self.build.assert_not_called()

    def test_old_failed_refresh_cannot_remove_a_new_connection(self):
        self.reject_token()
        storage.save_youtube_connection("user_test", {"refreshToken": "new-token"})
        with self.assertRaises(youtube.YouTubeConnectionExpired):
            youtube._service("expired-token", "user_test")
        self.assertEqual(storage.get_youtube_connection("user_test")["refreshToken"], "new-token")

    def test_invalid_grant_during_upload_does_not_retry_insert(self):
        service = MagicMock()
        request = service.videos.return_value.insert.return_value
        request.next_chunk.side_effect = RefreshError("invalid_grant: Bad Request")
        with patch.object(youtube, "_service", return_value=service):
            with self.assertRaises(youtube.YouTubeConnectionExpired):
                youtube.publish({}, "test.mp4", "user_test")
        self.assertIsNone(storage.get_youtube_connection("user_test"))
        service.videos.return_value.insert.assert_called_once()
        request.next_chunk.assert_called_once()
        self.sleep.assert_not_called()

    def test_expired_authorization_while_checking_stats_keeps_cached_views(self):
        self.reject_token()
        result = youtube.stats({"id": "clip_auth_test"}, {"postId": "video_test", "views": 123}, "user_test")
        self.assertEqual(result["views"], 123)
        self.assertIsNone(storage.get_youtube_connection("user_test"))


if __name__ == "__main__":
    unittest.main()
