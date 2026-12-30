<p align="left">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/public/brand/encore-logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="frontend/public/brand/encore-logo-light.svg" />
    <img alt="Encore" src="frontend/public/brand/encore-logo-dark.svg" width="180" />
  </picture>
</p>

# Encore

**The second take that lands.** Upload a long video, review the standout moments Encore proposes, accept or reject each one, and Encore cuts the clip, writes minimal editorial captions, generates the post copy and hashtags, and publishes directly to YouTube Shorts. Later it checks the live post, grades whether it hit or flopped against your rolling median, and feeds that outcome back into your playbook memory so every suggestion gets sharper.

**Live Production App:** [https://useencore.vercel.app](https://useencore.vercel.app)

Long take in, standalone Shorts out.

---

## System Architecture

Encore is split into a Next.js 15 frontend deployed on Vercel and a capability-gated FastAPI backend deployed on Render, backed by Neon PostgreSQL, AI analysis pipelines, and direct YouTube publishing.

```mermaid
flowchart TD
    Clients["Creators & Admins (Desktop / Mobile Browsers)"]
    Vercel["Vercel Frontend (useencore.vercel.app / Next.js 15 App Router)"]
    LB["Client Health-Aware Load Balancer (loadBalancer.ts, circuit breaker)"]
    Render["Render Backend Cluster (FastAPI + Uvicorn multi-worker pool)"]
    DB["Neon PostgreSQL (Users, Projects, Clips, Posts, Sessions, Passkeys, OAuth, DNA)"]
    AI["Media & AI Engine (Gemini Video/Text, Minds Agent, faster-whisper, FFmpeg/FFprobe)"]
    AuthExt["Identity & Publishing (Google OAuth, GitHub OAuth, WebAuthn Passkeys, YouTube Data API v3)"]
    Email["HTTPS Email Delivery (Brevo, Resend, SendGrid APIs + SMTP fallback)"]

    Clients --> Vercel
    Vercel --> LB
    LB -->|"X-Encore-Instance / /api/health/live"| Render
    Render --> DB
    Render --> AI
    Render --> AuthExt
    Render --> Email
```

- **Vercel Frontend (`frontend/`):** Next.js 15 (App Router) + React 19 + TypeScript + Tailwind CSS v4. Includes a `/api` rewrite proxy and `frontend/src/lib/loadBalancer.ts`, which supports least-active-requests distribution with round-robin tie-breaking and automatic circuit-breaker failover across `NEXT_PUBLIC_BACKEND_URLS`.
- **Render Backend (`backend/`):** FastAPI + Pydantic v2 + SQLAlchemy + Uvicorn (`WEB_CONCURRENCY` multi-worker pool defined in `render.yaml`). Exposes `/api/health` for honest capability reporting and `/api/health/live` for load-balancer liveness probes, returning an `X-Encore-Instance` header on every response.
- **Database Persistence:** PostgreSQL (Neon in production) stores user profiles, role assignments, sessions, passkey credentials, YouTube OAuth connections and state, ephemeral OAuth/OTP tokens, projects, moments, clips, posts, notifications, and live Editorial DNA prompt overrides.

---

## Creator & Learning Loop

```mermaid
flowchart LR
    Upload["1. Upload Long Take"] --> Transcribe["2. FFprobe & Whisper Transcribe"]
    Transcribe --> Detect["3. Editorial DNA Moment Detection"]
    Detect --> Review["4. Creator Review & AI Chat"]
    Review --> Cut["5. FFmpeg Cut + Minimal Editorial Captions"]
    Cut --> Publish["6. Publish to YouTube Shorts"]
    Publish --> Grade["7. 24h+ Performance Grading (Hit / Mid / Flop vs Median)"]
    Grade --> Playbook["8. Playbook Memory Feedback"]
    Playbook -->|"Smarter hooks & recuts"| Detect
```

Every stage runs real integrations when credentials and binaries are available, and degrades cleanly to deterministic fallbacks when they are not.

---

## Core Capabilities

- **Cut-Room Editor (`/editor`):** Filmstrip and waveform timeline, transport bar, moment review cards, clip context menu, minimal editorial captioning, and live progress tracking that stays synced across devices and tabs.
- **Editorial DNA (v1.1):** Filmmaker, video editor, and motion designer system prompts live in `backend/app/services/editorial_dna.py`. Super admins and editors can edit prompt sections directly from the Admin Console; overrides persist in PostgreSQL and sync immediately into every AI analysis, caption, chat, and review call.
- **Calendar-Aligned Analytics (`/analytics`, `/home`):** Metrics reset on calendar boundaries (Weekly on Sundays, Monthly on the 1st, 6-Month on Jan 1 / Jul 1, Yearly on Jan 1), tracking views, uploads, likes, hit rate, rolling median views, and percentage deltas.
- **Multi-Device Cloud Sync & Auth:** Supports Google OAuth, GitHub OAuth, Email OTP, Magic Links, and WebAuthn Passkeys. Accounts, YouTube connections, projects, cuts, chat history, and deletions sync across devices via PostgreSQL. Includes session idle timeout, active device tracking with sign-out-all-devices, and 7-day soft account deactivation with OTP confirmation.
- **Production HTTPS Email Delivery:** Outbound SMTP ports are often blocked on cloud hosts, so `backend/app/services/email.py` delivers OTP codes, invites, security alerts, and notifications over HTTPS port 443 via Brevo, Resend, or SendGrid APIs (with fast-fail SMTP fallback for local dev).
- **Load Balancing & Multi-Worker Pooling:** `render.yaml` runs multi-worker Uvicorn with tuned SQLAlchemy connection pooling (`DB_POOL_SIZE`, `DB_MAX_OVERFLOW`, `DB_POOL_RECYCLE`), PostgreSQL-backed ephemeral stores for cross-worker OAuth/OTP state, and a client-side failover balancer with `/api/lb/status` monitoring.
- **Role-Based Admin Console (`/admin`):** Protected by step-up OTP verification and role-based access control (`superadmin`, `editor`, `viewer`). Unauthorized visitors redirect to `/home` (if signed in) or `/signin` (if signed out). Includes user avatars, analytics charts, PostgreSQL storage metrics, load-balancer pool status, and live Editorial DNA editing.

---

## Repository Structure

```text
Encore/
├── frontend/      Next.js 15 App Router creator UI, load balancer, and Admin Console
├── backend/       FastAPI pipeline, Editorial DNA, PostgreSQL models, and tests
├── render.yaml    Render multi-worker web service blueprint
├── LICENSE
└── README.md
```

---

## Frontend Pages

| Route | Purpose |
|---|---|
| `/` | Landing page with interactive edge-blur marquee hero, staggered showcase, and rally wordmark footer |
| `/signin`, `/signup` | Authentication via Google, GitHub, Email OTP, Magic Link, and Passkeys |
| `/onboarding` | Creator profile and initial setup flow |
| `/home` | Project workspace, calendar-aligned performance summary, and quick actions |
| `/editor` | Cut-room editor with timeline, moment review, AI chat, captions, and YouTube Shorts publishing |
| `/analytics` | Channel performance charts, hit/mid/flop verdict breakdown, and rolling median deltas |
| `/history` | Synced project archive with loading indicators and cross-device deletion |
| `/profile` | Creator identity, YouTube subscriber sync, and experience level controls |
| `/settings` | Account preferences, YouTube connection, active devices/security, and 7-day deactivation flow |
| `/admin` | Role-based Admin Console (analytics, users, storage, load balancer pool, Editorial DNA editor) |
| `/admin/invite` | Admin invitation acceptance flow |

---

## Backend API Groups

Interactive Swagger UI is served at `/docs` (ReDoc at `/redoc`, OpenAPI schema at `/openapi.json`).

| Group | Module | Responsibilities |
|---|---|---|
| Health | `app/main.py` | `GET /api/health` (real vs fallback capabilities), `GET /api/health/live` |
| Auth | `routes/auth.py` | Email OTP, magic links, Google/GitHub OAuth, WebAuthn passkeys, sessions, active devices, 7-day deactivation |
| Projects & Videos | `routes/projects.py`, `routes/videos.py` | Upload long takes, background transcription, project CRUD, cross-device sync |
| Moments & Clips | `routes/moments.py`, `routes/clips.py` | Moment proposals, accept/reject decisions, FFmpeg clip rendering |
| Captions | `routes/captions.py` | Minimal editorial caption cues and transcript alignment |
| Publishing | `routes/posts.py`, `routes/youtube.py` | YouTube OAuth persistence, Shorts upload, live 24h+ post checking and grading |
| AI & Playbook | `routes/messages.py`, `routes/mind.py` | Creator chat, Minds agent integration, Editorial DNA guidance, playbook memory |
| Analytics & Settings | `routes/analytics.py`, `routes/settings.py`, `routes/notifications.py` | Calendar-aligned metrics, creator preferences, in-app and email notifications |
| Admin | `routes/admin.py` | RBAC user management, invites, step-up auth, storage telemetry, Editorial DNA overrides |

---

## Local Setup

### Prerequisites

- Node.js 20+ (24.x in production on Vercel)
- Python 3.11+
- Optional: `ffmpeg` and `ffprobe` on `PATH` for real probing, clip cutting, and Whisper decoding
- Optional: PostgreSQL connection string (defaults to local SQLite/JSON storage when `DATABASE_URL` is unset)

### 1. Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
# Optional real media/AI/YouTube integrations:
# pip install -r requirements-optional.txt

Copy-Item .env.example .env
uvicorn app.main:app --host 127.0.0.1 --port 5000 --reload
```

Open [http://127.0.0.1:5000/docs](http://127.0.0.1:5000/docs) for Swagger UI and [http://127.0.0.1:5000/api/health](http://127.0.0.1:5000/api/health) to inspect active integrations.

### 2. Frontend

```powershell
cd frontend
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

---

## Configuration

Copy `backend/.env.example` to `backend/.env` (never commit `.env` or secret values).

| Variable | Purpose | Default / Notes |
|---|---|---|
| `DATABASE_URL` | PostgreSQL URL (Neon / Supabase / local Postgres) | Empty uses local fallback |
| `AUTH_SECRET` | Session signing secret (set explicitly in production) | Derived or random in dev |
| `FRONTEND_ORIGIN` | Deployed frontend origin for redirects and CORS | `https://useencore.vercel.app` in prod |
| `CORS_ORIGINS` | Comma-separated allowed browser origins | Localhost defaults + prod origins |
| `GEMINI_API_KEY` | Gemini API key for video and text analysis | Optional |
| `GEMINI_MODEL_TEXT` / `GEMINI_MODEL_VIDEO` | Gemini model IDs | `gemini-3.8-flash` |
| `MINDS_BUILDER_API_KEY` / `MINDS_ID` | Minds Builder API key and optional Mind pin | Optional |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` / `YOUTUBE_REDIRECT_URI` | YouTube Data API v3 OAuth credentials | Optional |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` / `GITHUB_REDIRECT_URI` | GitHub OAuth credentials | `https://useencore.vercel.app/api/auth/github/callback` in prod |
| `BREVO_API_KEY` / `RESEND_API_KEY` / `SENDGRID_API_KEY` | Production HTTPS email APIs (port 443) | Brevo recommended for port-443 reliability |
| `EMAILS_FROM` / `RESEND_FROM` / `EMAILS_REPLY_TO` | Sender and reply-to email addresses | Optional |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASSWORD` | Local SMTP fallback | Typically blocked on cloud hosts |
| `WEB_CONCURRENCY` / `DB_POOL_SIZE` / `DB_MAX_OVERFLOW` / `DB_POOL_RECYCLE` | Multi-worker and PostgreSQL pool tuning | `2` / `5` / `10` / `300` |
| `WHISPER_MODEL` | `faster-whisper` model size | `base` |
| `NEXT_PUBLIC_BACKEND_URL` | Frontend primary backend origin (Vercel env) | `http://127.0.0.1:5000` in dev |
| `NEXT_PUBLIC_BACKEND_URLS` | Optional comma-separated backend origins for LB pool | Optional |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Google Sign-In client ID (Vercel env) | Optional |

### Capability-Gated Integrations

| Capability | Real When | Fallback |
|---|---|---|
| `ffmpeg` / `ffprobe` | Binaries are installed on `PATH` | `184s` duration fallback, source preserved |
| `whisper` | `faster-whisper` installed and `ffmpeg` present | Positional moment beats |
| `gemini` | `GEMINI_API_KEY` configured | Deterministic analysis fallback |
| `minds` | `MINDS_BUILDER_API_KEY` configured | Local memory-guided review/chat |
| `youtube` | `google-api-python-client` + OAuth env set | Simulated publish URL and stats |

---

## Testing

```powershell
# Backend unit and integration tests
cd backend
.\.venv\Scripts\python.exe -m unittest discover -s tests

# In-process end-to-end pipeline smoke test
.\.venv\Scripts\python.exe -m app.scripts.smoke

# Frontend type-check and production build
cd ..\frontend
npx tsc --noEmit
npm run build
```

---

## Next Steps (Roadmap)

1. **Post Scheduling:** Timezone-aware publish queue allowing creators to schedule Shorts for optimal publish windows derived from their channel analytics, with automated background YouTube uploads and failure retries.
2. **AI Voice Assistance:** Hands-free conversational voice co-editor so creators can direct cuts, approve or reject proposed moments, adjust captions, and query live analytics using natural speech inside the cut room.
3. **Integration of Top-Tier Models:** Pluggable multi-model router across frontier video, reasoning, and speech models (Gemini, Claude, GPT, and next-generation multimodal pipelines) with task-based quality/latency routing and automatic provider failover.

---

## License

See [LICENSE](LICENSE).
