"""Encore API entrypoint.

Wires CORS for the Next.js dev server, ensures the data/upload dirs exist on
startup, exposes an honest capability probe at /api/health, and mounts the
route groups. Booting requires nothing beyond fastapi/uvicorn — every real
integration is capability-gated behind its service module.

FastAPI generates an OpenAPI (Swagger) schema for every route, served as
interactive Swagger UI at /docs (ReDoc at /redoc, raw schema at /openapi.json).
Run with `python -m app` (binds :5000) or the uvicorn CLI.
"""

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse

from .config import CORS_ORIGINS, capabilities
from . import storage
from .db import init_db
from .services.email import email_capabilities
from .services import ephemeral_store, passkeys, review_mailer, sessions

INSTANCE_ID = (
    os.getenv("RENDER_INSTANCE_ID") or os.getenv("HOSTNAME") or f"pid-{os.getpid()}"
).strip()
try:
    WORKERS_COUNT = max(1, int(os.getenv("WEB_CONCURRENCY", "1") or "1"))
except ValueError:
    WORKERS_COUNT = 1
from .routes import (
    admin,
    analytics,
    auth,
    captions,
    clips,
    messages,
    mind,
    moments,
    notifications,
    posts,
    projects,
    settings,
    videos,
    youtube,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    import threading

    storage.ensure_dirs()
    init_db()
    try:
        storage.migrate_legacy_youtube_connections()
    except Exception:
        pass
    try:
        passkeys.migrate_legacy_passkeys()
    except Exception:
        pass
    try:
        admin.sync_bootstrap_admins()
    except Exception:
        pass
    try:
        sessions.migrate_legacy_json_sessions()
    except Exception:
        pass
    try:
        auth.purge_expired_deactivated_accounts()
    except Exception:
        pass

    stop_event = threading.Event()

    def _purge_loop() -> None:
        while not stop_event.wait(3600):
            try:
                auth.purge_expired_deactivated_accounts()
            except Exception:
                pass
            try:
                ephemeral_store.prune_expired()
            except Exception:
                pass

    threading.Thread(target=_purge_loop, daemon=True).start()
    review_mailer.start_background_mailer(stop_event)
    yield
    stop_event.set()


app = FastAPI(
    title="Encore API",
    description=(
        "Long take in, standalone Shorts out — upload, moment detection, clip "
        "render, publish, and performance check.\n\n"
        "This page is the interactive **Swagger UI**. The raw OpenAPI schema is "
        "at `/openapi.json`, and ReDoc at `/redoc`. `GET /api/health` reports "
        "which integrations are real vs. simulated right now."
    ),
    version="0.1.0",
    lifespan=lifespan,
    docs_url="/docs",       # Swagger UI (default, set explicitly for clarity)
    redoc_url="/redoc",     # ReDoc
    openapi_url="/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "X-Analytics-Refreshing",
        "X-YouTube-Refreshing",
        "X-Admin-StepUp-Required",
        "X-Encore-Instance",
    ],
)


@app.middleware("http")
async def attach_instance_header(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Encore-Instance"] = INSTANCE_ID
    return response


@app.exception_handler(Exception)
async def unhandled_exception(_request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=500,
        content={"detail": f"{type(exc).__name__}: {exc}"},
    )

@app.get("/", include_in_schema=False)
async def root() -> RedirectResponse:
    """Land visitors straight on the Swagger UI."""
    return RedirectResponse(url="/docs")


@app.get("/api/health/live", tags=["meta"])
async def health_live() -> JSONResponse:
    """Fast zero-I/O liveness probe for Render and load balancers."""
    return JSONResponse(
        content={
            "status": "ok",
            "instanceId": INSTANCE_ID,
            "workers": WORKERS_COUNT,
        },
        headers={"Cache-Control": "no-store"},
    )


@app.get("/api/health", tags=["meta"])
async def health() -> dict:
    """What's real vs. simulated right now - reflects installed tools/keys."""
    caps = capabilities()
    caps["email"] = email_capabilities()
    return {
        "status": "ok",
        "instanceId": INSTANCE_ID,
        "workers": WORKERS_COUNT,
        "capabilities": caps,
    }


app.include_router(auth.router, prefix="/api/auth", tags=["auth"])
app.include_router(videos.router, prefix="/api/videos", tags=["videos"])
app.include_router(moments.router, prefix="/api/moments", tags=["moments"])
app.include_router(captions.router, prefix="/api/captions", tags=["captions"])
app.include_router(clips.router, prefix="/api/clips", tags=["clips"])
app.include_router(posts.router, prefix="/api/posts", tags=["posts"])
app.include_router(messages.router, prefix="/api/messages", tags=["messages"])
app.include_router(projects.router, prefix="/api/projects", tags=["projects"])
app.include_router(settings.router, prefix="/api/settings", tags=["settings"])
app.include_router(youtube.router, prefix="/api/youtube", tags=["youtube"])
app.include_router(analytics.router, prefix="/api/analytics", tags=["analytics"])
app.include_router(mind.router, prefix="/api/mind", tags=["mind"])
app.include_router(notifications.router, prefix="/api/notifications", tags=["notifications"])
app.include_router(admin.router, prefix="/api/admin", tags=["admin"])
