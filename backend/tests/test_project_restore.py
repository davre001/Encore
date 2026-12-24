import asyncio
import tempfile
import threading
import unittest
from contextlib import ExitStack
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import db as database, storage
from app.dependencies import get_user_id
from app.models.schemas import ProjectResponse
from app.routes import projects


class ProjectRestoreTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        directory = stack.enter_context(tempfile.TemporaryDirectory())
        stack.enter_context(patch.object(storage, "DATA_DIR", directory))
        stack.enter_context(patch.object(storage, "UPLOAD_DIR", directory))
        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        stack.callback(engine.dispose)
        database.Base.metadata.create_all(engine)
        sessions = sessionmaker(bind=engine)
        stack.enter_context(patch.object(database, "SessionLocal", sessions))
        stack.enter_context(patch.object(projects, "SessionLocal", sessions))
        stack.enter_context(patch.object(projects, "_PROJECT_READ_TIMEOUT", 0.05))
        self.app = FastAPI()
        self.app.include_router(projects.router, prefix="/api/projects")
        self.app.dependency_overrides[get_user_id] = lambda: "user_test"

    def snapshot(self, name="Latest saved draft", updated=2, user="user_test"):
        return {
            "id": "proj_test", "userId": user, "name": name,
            "videoId": "vid_test", "status": "draft", "takeIn": 3, "takeOut": 20,
            "playhead": 7, "takeSegments": [], "clips": [],
            "effects": {"rotate": 90, "flip": True, "aspect": "1:1", "captionTracks": []},
            "createdAt": 1, "updatedAt": updated,
        }

    async def test_successful_database_save_keeps_a_complete_local_snapshot(self):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
            saved = await client.post("/api/projects", json=self.snapshot())
            self.assertEqual(saved.status_code, 200)
            record = storage.get_project("proj_test")
            self.assertEqual(record["userId"], "user_test")
            self.assertEqual(record["effects"]["rotate"], 90)
            self.assertEqual(record["playhead"], 7)
            self.assertEqual(record["videoId"], "vid_test")
            updated = await client.patch("/api/projects/proj_test", json={"name": "Updated draft", "playhead": 12})
            self.assertEqual(updated.status_code, 200)
            record = storage.get_project("proj_test")
            self.assertEqual(record["name"], "Updated draft")
            self.assertEqual(record["playhead"], 12)
            self.assertEqual(record["effects"]["rotate"], 90)

    async def test_slow_database_restores_latest_saved_snapshot(self):
        storage.save_project(self.snapshot())
        release = threading.Event()

        def slow_read(*args):
            release.wait(5)
            return None

        with patch.object(projects, "_read_project", side_effect=slow_read):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                try:
                    response = await asyncio.wait_for(client.get("/api/projects/proj_test"), timeout=0.5)
                finally:
                    release.set()
        self.assertEqual(response.status_code, 200)
        restored = response.json()
        self.assertEqual(restored["name"], "Latest saved draft")
        self.assertEqual(restored["effects"]["aspect"], "1:1")
        self.assertEqual(restored["videoId"], "vid_test")
        self.assertEqual(restored["playhead"], 7)

    async def test_unavailable_uncached_project_returns_retryable_status(self):
        release = threading.Event()

        def slow_read(*args):
            release.wait(5)
            return None

        with patch.object(projects, "_read_project", side_effect=slow_read):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                try:
                    response = await asyncio.wait_for(client.get("/api/projects/proj_test"), timeout=0.5)
                finally:
                    release.set()
        self.assertEqual(response.status_code, 503)

    async def test_a_snapshot_never_restores_another_users_project(self):
        storage.save_project(self.snapshot(user="other_user"))
        with patch.object(projects, "_read_project", return_value=None):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                response = await client.get("/api/projects/proj_test")
        self.assertEqual(response.status_code, 404)

    def test_a_late_older_database_read_cannot_overwrite_a_newer_save(self):
        storage.save_project(self.snapshot(updated=20))
        old = ProjectResponse.model_validate(self.snapshot(name="Old draft", updated=10))
        returned = projects._cache_project(old, "user_test")
        self.assertEqual(returned.name, "Latest saved draft")
        self.assertEqual(storage.get_project("proj_test")["updatedAt"], 20)

    async def test_slow_home_project_list_uses_only_this_users_saved_projects(self):
        storage.save_project(self.snapshot())
        storage.save_project({**self.snapshot(user="other_user"), "id": "proj_other"})
        release = threading.Event()

        def slow_read(*args):
            release.wait(5)
            return []

        with patch.object(projects, "_read_projects", side_effect=slow_read):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://test") as client:
                try:
                    response = await asyncio.wait_for(client.get("/api/projects"), timeout=0.5)
                finally:
                    release.set()
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["id"] for row in response.json()], ["proj_test"])


if __name__ == "__main__":
    unittest.main()
