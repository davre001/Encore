import asyncio
import os
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import FastAPI

from app.dependencies import get_user_id
from app.routes import videos


class ChunkedUploadTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.patches = [
            patch.object(videos.storage, "UPLOAD_DIR", self.directory.name),
            patch.object(videos.storage, "DATA_DIR", self.directory.name),
            patch.object(videos.storage, "ensure_dirs"),
            patch.object(videos.shutil, "disk_usage", return_value=SimpleNamespace(free=10 * 1024**3)),
            patch.object(videos, "_save_video_record", side_effect=self.capture),
        ]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)
        self.saved = None
        app = FastAPI()
        app.include_router(videos.router, prefix="/api/videos")
        app.dependency_overrides[get_user_id] = lambda: "user_test"
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        self.addAsyncCleanup(self.client.aclose)

    def capture(self, *, src_path, filename, user_id):
        with open(src_path, "rb") as source:
            self.saved = source.read()
        return {"id": "vid_test", "name": filename, "duration": 1, "createdAt": 1}

    async def start(self, indexed=True):
        params = {"filename": "test.mp4"}
        if indexed:
            params.update(size=10, chunk_size=4)
        response = await self.client.post("/api/videos/chunked/start", params=params)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["parallelChunks"], indexed)
        return "/api/videos/chunked/" + response.json()["uploadId"]

    async def test_out_of_order_parallel_chunks_and_retry(self):
        base = await self.start()
        responses = await asyncio.gather(*[
            self.client.post(base + "/chunk", params={"index": index}, content=content)
            for index, content in [(2, b"ij"), (0, b"abcd"), (1, b"efgh"), (1, b"efgh")]
        ])
        self.assertTrue(all(item.status_code == 200 for item in responses))
        result = await self.client.post(base + "/finish", params={"filename": "test.mp4"})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(self.saved, b"abcdefghij")
        self.assertEqual(len([path for path in os.listdir(self.directory.name) if path.endswith(".mp4")]), 1)
        repeated = await self.client.post(base + "/finish", params={"filename": "test.mp4"})
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.json(), result.json())

    async def test_incomplete_upload_cannot_finish(self):
        base = await self.start()
        await self.client.post(base + "/chunk", params={"index": 0}, content=b"abcd")
        response = await self.client.post(base + "/finish")
        self.assertEqual(response.status_code, 409)
        self.assertIsNone(self.saved)
        for index, content in [(1, b"efgh"), (2, b"ij")]:
            await self.client.post(base + "/chunk", params={"index": index}, content=content)
        response = await self.client.post(base + "/finish", params={"filename": "test.mp4"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.saved, b"abcdefghij")

    async def test_invalid_chunk_rejected(self):
        base = await self.start()
        for index, content in [(3, b"abcd"), (0, b"x"), (-1, b"abcd")]:
            response = await self.client.post(base + "/chunk", params={"index": index}, content=content)
            self.assertEqual(response.status_code, 400)

    async def test_legacy_sequential_client_still_works(self):
        base = await self.start(indexed=False)
        for index, content in enumerate([b"abcd", b"efgh", b"ij"]):
            response = await self.client.post(base + "/chunk", params={"index": index}, content=content)
            self.assertEqual(response.status_code, 200)
        response = await self.client.post(base + "/finish", params={"filename": "test.mp4"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.saved, b"abcdefghij")

    async def test_upload_size_limit_rejects_oversized_files(self):
        with patch.object(videos, "MAX_VIDEO_UPLOAD_BYTES", 8), patch.object(videos, "MAX_VIDEO_UPLOAD_MB", 50):
            # 1. Chunked start rejects oversized declared size
            res_start = await self.client.post(
                "/api/videos/chunked/start",
                params={"filename": "big.mp4", "size": 9, "chunk_size": 4},
            )
            self.assertEqual(res_start.status_code, 413)
            self.assertIn("50 MB", res_start.json()["detail"])

            # 2. Legacy append-only chunk rejects when cumulative bytes exceed limit
            legacy_base = await self.start(indexed=False)
            ok_chunk = await self.client.post(legacy_base + "/chunk", content=b"12345678")
            self.assertEqual(ok_chunk.status_code, 200)
            over_chunk = await self.client.post(legacy_base + "/chunk", content=b"9")
            self.assertEqual(over_chunk.status_code, 413)

            # 3. Raw upload rejects oversized body
            raw_over = await self.client.post(
                "/api/videos/raw",
                params={"filename": "big.mp4"},
                content=b"123456789",
            )
            self.assertEqual(raw_over.status_code, 413)

            # 4. Multipart upload rejects oversized body
            mp_over = await self.client.post(
                "/api/videos",
                files={"file": ("big.mp4", b"123456789", "video/mp4")},
            )
            self.assertEqual(mp_over.status_code, 413)

            # 5. File exactly at limit still succeeds
            raw_ok = await self.client.post(
                "/api/videos/raw",
                params={"filename": "ok.mp4"},
                content=b"12345678",
            )
            self.assertEqual(raw_ok.status_code, 200)
            self.assertEqual(self.saved, b"12345678")


if __name__ == "__main__":
    unittest.main()
