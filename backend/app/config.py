import importlib.util
import os
import secrets
import shutil

from dotenv import load_dotenv

load_dotenv()

# --- Paths -----------------------------------------------------------------
# Resolve UPLOAD_DIR / DATA_DIR against the backend root rather than the
# process CWD, so they land in the same place no matter where uvicorn is
# launched from (the old "../uploads" default was relative to the caller).
_HERE = os.path.dirname(os.path.abspath(__file__))  # .../backend/app
_BACKEND_ROOT = os.path.dirname(_HERE)  # .../backend


def _resolve(path: str) -> str:
    return path if os.path.isabs(path) else os.path.normpath(os.path.join(_BACKEND_ROOT, path))


UPLOAD_DIR = _resolve(os.getenv("UPLOAD_DIR", "../uploads"))
DATA_DIR = _resolve(os.getenv("DATA_DIR", "../data"))
MAX_VIDEO_UPLOAD_MB = int(os.getenv("MAX_VIDEO_UPLOAD_MB", "50"))
MAX_VIDEO_UPLOAD_BYTES = MAX_VIDEO_UPLOAD_MB * 1024 * 1024

# --- Credentials (empty string = not configured) ---------------------------
# Minds by Animoca Brands - Builder API. The key is a JWT minted at
# build.hellominds.ai; MINDS_ID pins one Mind (else the account's first enabled
# Mind is used), and MINDS_ALIAS names the conversation Encore talks through.
MINDS_BUILDER_API_KEY = os.getenv("MINDS_BUILDER_API_KEY", "").strip()
MINDS_ID = os.getenv("MINDS_ID", "").strip()
MINDS_BASE_URL = os.getenv("MINDS_BASE_URL", "").strip()  # empty -> api.build.hellominds.ai
MINDS_ALIAS = os.getenv("MINDS_ALIAS", "encore-notebook").strip()
# A Mind replies asynchronously, so a send is followed by polling its history.
MINDS_REPLY_TIMEOUT = float(os.getenv("MINDS_REPLY_TIMEOUT", "120"))
YOUTUBE_CLIENT_ID = os.getenv("YOUTUBE_CLIENT_ID", "").strip()
YOUTUBE_CLIENT_SECRET = os.getenv("YOUTUBE_CLIENT_SECRET", "").strip()
YOUTUBE_REFRESH_TOKEN = os.getenv("YOUTUBE_REFRESH_TOKEN", "").strip()
YOUTUBE_REDIRECT_URI = os.getenv(
    "YOUTUBE_REDIRECT_URI",
    "http://127.0.0.1:5000/api/youtube/callback",
).strip()
FRONTEND_ORIGIN = os.getenv("FRONTEND_ORIGIN", "http://localhost:3000").strip()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL_TEXT = os.getenv("GEMINI_MODEL_TEXT", "gemini-3.8-flash").strip()
GEMINI_MODEL_VIDEO = os.getenv("GEMINI_MODEL_VIDEO", "gemini-3.8-flash").strip()

# --- Auth -------------------------------------------------------------------
# Development gets a stable-enough secret from the Minds key when present, but
# production should set AUTH_SECRET explicitly so sessions survive restarts.
AUTH_SECRET = (
    os.getenv("AUTH_SECRET", "").strip()
    or MINDS_BUILDER_API_KEY
    or secrets.token_urlsafe(32)
)
AUTH_TOKEN_TTL_SECONDS = int(os.getenv("AUTH_TOKEN_TTL_SECONDS", str(60 * 60 * 24 * 7)))
SESSION_IDLE_TIMEOUT_SECONDS = int(float(os.getenv("SESSION_IDLE_TIMEOUT_MINUTES", "15")) * 60)

# --- Admin ------------------------------------------------------------------
MAIN_ADMIN_EMAIL = "davemode96@gmail.com"
_raw_admin_emails = os.getenv("ADMIN_EMAILS", MAIN_ADMIN_EMAIL)
ADMIN_EMAILS: set[str] = {
    email.strip().lower()
    for email in _raw_admin_emails.split(",")
    if email.strip()
} or {MAIN_ADMIN_EMAIL}
ADMIN_EMAILS.add(MAIN_ADMIN_EMAIL)
ADMIN_STEPUP_TTL_SECONDS = int(os.getenv("ADMIN_STEPUP_TTL_SECONDS", str(30 * 60)))
ADMIN_INVITE_TTL_HOURS = int(os.getenv("ADMIN_INVITE_TTL_HOURS", "48"))

# --- GitHub OAuth ----------------------------------------------------------
GITHUB_CLIENT_ID = os.getenv("GITHUB_CLIENT_ID", "").strip()
GITHUB_CLIENT_SECRET = os.getenv("GITHUB_CLIENT_SECRET", "").strip()
GITHUB_REDIRECT_URI = os.getenv(
    "GITHUB_REDIRECT_URI",
    "http://127.0.0.1:5000/api/auth/github/callback",
).strip()

# --- Tuning ----------------------------------------------------------------
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base")

# When a take's real length can't be probed (no ffprobe, or an undecodable
# stand-in), the timeline still needs a sane span. Mirrors the frontend's
# FALLBACK_DURATION in src/lib/mockEditor.ts so fallback == current app.
FALLBACK_DURATION = 184.0

# The creator's rolling median views, used to grade a post hit/mid/flop.
# Mirrors ANALYTICS_MEDIAN in src/lib/mockAnalytics.ts.
ANALYTICS_MEDIAN = 4100

# How long a post must be live before its view count is allowed to mean anything.
# A Short checked seconds after upload always reads 0 views, which grades as a
# flop — and that verdict was fed to the playbook, teaching the AI that a hook
# style had failed moments after it went up. Override with VERDICT_MIN_AGE_HOURS.
VERDICT_MIN_AGE_MS = int(float(os.getenv("VERDICT_MIN_AGE_HOURS", "24")) * 60 * 60 * 1000)

# --- Server ----------------------------------------------------------------
# Bind address for `python -m app`. Default port 5000 (override via env or the
# uvicorn CLI's --port). uvicorn --port always wins when launched that way.
HOST = os.getenv("HOST", "127.0.0.1")
PORT = int(os.getenv("PORT", "5000"))

# --- CORS ------------------------------------------------------------------
_cors_origins = [
    origin.strip().rstrip("/")
    for origin in os.getenv(
        "CORS_ORIGINS", "http://localhost:3000,http://localhost:3001"
    ).split(",")
    if origin.strip()
]
# FRONTEND_ORIGIN already identifies the one deployed UI used by OAuth
# redirects. Include that exact origin in CORS too so production browser
# requests cannot drift from the redirect configuration.
CORS_ORIGINS = list(dict.fromkeys([
    *_cors_origins,
    FRONTEND_ORIGIN.rstrip("/"),
    # Publishing goes directly to Render rather than through the upload proxy.
    # Keep the deployed Encore UI trusted even if Render still has local defaults.
    "https://useencore.vercel.app",
    "https://encore-dun-eight.vercel.app",
]))


def _has_module(name: str) -> bool:
    """True if an import would succeed, without actually importing it."""
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError):
        return False


def capabilities() -> dict[str, bool]:
    """Which real integrations are wired vs. simulated, right now.

    Pure probe - checks for binaries, importable packages, and credentials, but
    never imports the heavy libs. Returned verbatim by GET /api/health so the
    running server is always honest about what is real.
    """
    ffmpeg = shutil.which("ffmpeg") is not None
    ffprobe = shutil.which("ffprobe") is not None
    return {
        "ffmpeg": ffmpeg,
        "ffprobe": ffprobe,
        # faster-whisper decodes audio through ffmpeg, so it needs both.
        "whisper": _has_module("faster_whisper") and ffmpeg,
        # Minds talks plain HTTP through httpx (a core dep), so the key is the
        # only gate - there is no Python SDK for the Animoca Builder API.
        "minds": bool(MINDS_BUILDER_API_KEY),
        "gemini": bool(GEMINI_API_KEY),
        "youtube": bool(YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET)
        and _has_module("googleapiclient"),
    }
