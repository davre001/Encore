import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

from google.oauth2.credentials import Credentials
from googleapiclient.http import HttpRequest, MediaFileUpload
from httplib2 import Http, Response

from app.services import youtube


class YouTubeResumableTransportTests(unittest.TestCase):
    def test_upload_continues_after_308_without_location_header(self):
        credentials = Credentials(
            token="test-access-token", refresh_token="test-refresh-token",
            token_uri="https://oauth2.googleapis.com/token",
            client_id="test-client", client_secret="test-secret",
            expiry=datetime(2099, 1, 1),
        )
        service = MagicMock()
        requests = []

        def build_service(*args, **kwargs):
            transport = kwargs["http"]

            def insert(*, part, body, media_body):
                return HttpRequest(
                    http=transport, postproc=lambda response, content: json.loads(content),
                    uri="https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable",
                    method="POST", body=json.dumps(body),
                    headers={"content-type": "application/json"}, resumable=media_body,
                )

            service.videos.return_value.insert.side_effect = insert
            return service

        def respond(http, connection, uri, method, body, headers):
            requests.append((method, headers, body.read() if hasattr(body, "read") else body))
            if len(requests) == 1:
                return Response({"status": "200", "location": "https://www.googleapis.com/upload/session_test"}), b""
            if len(requests) == 2:
                # YouTube's normal response to a nonfinal upload chunk.
                return Response({"status": "308", "range": "bytes=0-3"}), b""
            return Response({"status": "200"}), b'{"id":"yt_test"}'

        updates = []
        with tempfile.TemporaryDirectory() as directory:
            video = Path(directory) / "test.mp4"
            video.write_bytes(b"abcdefgh")
            media = MediaFileUpload(str(video), chunksize=4, resumable=True)
            with (
                media.stream(),
                patch.object(youtube, "_refresh_token_for_user", return_value="test-refresh-token"),
                patch.object(youtube, "YOUTUBE_CLIENT_ID", "test-client"),
                patch.object(youtube, "YOUTUBE_CLIENT_SECRET", "test-secret"),
                patch.object(youtube, "Credentials", return_value=credentials),
                patch.object(credentials, "refresh"),
                patch.object(youtube, "build", side_effect=build_service),
                patch.object(youtube, "MediaFileUpload", return_value=media),
                patch.object(Http, "_conn_request", autospec=True, side_effect=respond),
            ):
                result = youtube.publish({"title": "Test cut"}, str(video), "user_test", lambda *args: updates.append(args))
        self.assertEqual(result["postId"], "yt_test")
        self.assertEqual([row[0] for row in requests], ["POST", "PUT", "PUT"])
        self.assertEqual(requests[1][1]["content-range"], "bytes 0-3/8")
        self.assertEqual(requests[2][1]["content-range"], "bytes 4-7/8")
        self.assertEqual(requests[1][2], b"abcd")
        self.assertEqual(requests[2][2], b"efgh")
        service.videos.return_value.insert.assert_called_once()
        self.assertTrue(any(row[0] == "uploading" for row in updates))


if __name__ == "__main__":
    unittest.main()
