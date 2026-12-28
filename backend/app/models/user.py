"""SQLAlchemy User model for PostgreSQL database."""

import time
import uuid
from sqlalchemy import Column, String, Integer, BigInteger, Boolean, Float, Text
from ..db import Base
from ..services.security import hash_password, verify_password


class User(Base):
    __tablename__ = "users"

    id = Column(String, primary_key=True, index=True)
    email = Column(String, unique=True, index=True, nullable=False)
    password_hash = Column(String, nullable=True)
    name = Column(String, nullable=False, default="Creator")
    picture = Column(String, nullable=True)
    handle = Column(String, nullable=True)
    niche = Column(String, nullable=True)
    bio = Column(Text, nullable=True)
    experience_level = Column(String, nullable=False, default="new")
    subscriber_count = Column(BigInteger, nullable=False, default=0)
    onboarded = Column(Boolean, nullable=False, default=False)
    auth_provider = Column(String, nullable=False, default="local")
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))
    deactivated_at = Column(BigInteger, nullable=True)
    deletion_scheduled_at = Column(BigInteger, nullable=True)
    deactivation_reason = Column(Text, nullable=True)
    review_window_hours = Column(Integer, nullable=True)
    ai_permission_mode = Column(String, nullable=True)
    last_review_email_at = Column(BigInteger, nullable=True)
    sessions_revoked_before = Column(BigInteger, nullable=True)
    role = Column(String, nullable=False, default="user")
    suspended = Column(Boolean, nullable=False, default=False)
    suspended_reason = Column(Text, nullable=True)

    def check_password(self, password: str) -> bool:
        """Check plain password against stored hash."""
        if not self.password_hash:
            return False
        return verify_password(password, self.password_hash)

    def set_password(self, password: str) -> None:
        """Hash and set a new password."""
        self.password_hash = hash_password(password)

    @classmethod
    def new_id(cls) -> str:
        return f"user_{uuid.uuid4().hex[:8]}"


class PasswordReset(Base):
    __tablename__ = "password_resets"

    id = Column(String, primary_key=True, index=True)
    email = Column(String, index=True, nullable=False)
    code = Column(String(6), nullable=False)
    expires_at = Column(BigInteger, nullable=False)
    used = Column(Boolean, default=False, nullable=False)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"reset_{uuid.uuid4().hex[:8]}"


class Project(Base):
    __tablename__ = "projects"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=True, index=True)
    name = Column(String, nullable=False, default="Untitled")
    video_id = Column(String, nullable=True)
    media_url = Column(String, nullable=True)
    status = Column(String, nullable=False, default="draft")
    # Post outcome — persisted when a cut from this project is published/checked,
    # so History can tell a draft apart from a posted hit / mid / flop.
    verdict = Column(String, nullable=True)
    views = Column(BigInteger, nullable=True)
    post_url = Column(String, nullable=True)
    post_id = Column(String, nullable=True)
    playhead = Column(Float, default=0.0)
    take_in = Column(Float, default=0.0)
    take_out = Column(Float, default=0.0)
    take_segments = Column(Text, default="[]")
    clips_data = Column(Text, default="[]")
    effects = Column(Text, default="{}")
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))
    updated_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"proj_{uuid.uuid4().hex[:8]}"


class MindMemory(Base):
    __tablename__ = "mind_memories"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=True, index=True)
    category = Column(String, nullable=False, default="general")  # "tenet", "playbook", "preference", "context", "history"
    key = Column(String, nullable=True, index=True)  # e.g. "standing_rules", "hook_preference", "editing_style"
    content = Column(Text, nullable=False)
    metadata_json = Column(Text, default="{}")
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))
    updated_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"mem_{uuid.uuid4().hex[:8]}"


class ChatMessage(Base):
    """One line of a project's chat thread.

    `thread_id` is the project the line belongs to, and `user_id` is who said it.
    The thread used to be keyed by the video instead, which let two projects
    share a history: the editor's thread id was `video?.id || projectId`, so a
    session that had uploaded a take wrote under the video while a session that
    had not wrote under the project, and whichever project was open read both.
    Rows written before this column existed keep `thread_id` as NULL and are
    simply never matched again.
    """

    __tablename__ = "chat_messages"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=True, index=True)
    thread_id = Column(String, nullable=True, index=True)
    role = Column(String, nullable=False)  # "you", "mind"
    text = Column(Text, nullable=False)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"msg_{uuid.uuid4().hex[:8]}"


class PostAnalytics(Base):
    __tablename__ = "post_analytics"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=True, index=True)
    project_id = Column(String, nullable=True, index=True)
    video_id = Column(String, nullable=True)
    clip_id = Column(String, nullable=True)
    post_id = Column(String, nullable=True)
    title = Column(String, nullable=False)
    hook = Column(String, nullable=True)
    views = Column(BigInteger, nullable=False, default=0)
    verdict = Column(String, nullable=False, default="mid")  # "hit", "mid", "flop"
    day = Column(String, nullable=False, default="Today")
    post_url = Column(String, nullable=True)
    note = Column(Text, nullable=True)
    likes = Column(BigInteger, nullable=True)
    comments = Column(BigInteger, nullable=True)
    review_email_sent_at = Column(BigInteger, nullable=True)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"post_{uuid.uuid4().hex[:8]}"


class PlaybookRule(Base):
    __tablename__ = "playbook_rules"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=True, index=True)
    style = Column(String, nullable=False, index=True)  # e.g. "Confession hook", "Rant"
    sample = Column(BigInteger, default=1)
    hit_rate = Column(Float, default=0.5)
    note = Column(Text, nullable=True)
    locked = Column(Boolean, default=False)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))
    updated_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"rule_{uuid.uuid4().hex[:8]}"


class Notification(Base):
    __tablename__ = "notifications"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=False, index=True)
    kind = Column(String, nullable=False, default="info")  # "video_review" | "engagement" | "security_login" | "info"
    title = Column(String, nullable=False)
    body = Column(Text, nullable=False, default="")
    href = Column(String, nullable=True)
    dedupe_key = Column(String, nullable=True, index=True)
    read_at = Column(BigInteger, nullable=True)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"ntf_{uuid.uuid4().hex[:10]}"


class UserSession(Base):
    __tablename__ = "user_sessions"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=False, index=True)
    device = Column(String, nullable=False, default="Web browser")
    device_type = Column(String, nullable=False, default="desktop")
    fingerprint = Column(String, nullable=True, index=True)
    user_agent = Column(Text, nullable=True)
    ip = Column(String, nullable=False, default="Unknown")
    location = Column(String, nullable=False, default="Unknown location")
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))
    last_active_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))
    revoked = Column(Boolean, nullable=False, default=False)

    @classmethod
    def new_id(cls) -> str:
        return f"sess_{uuid.uuid4().hex[:10]}"


class ProjectProgress(Base):
    __tablename__ = "project_progress"

    project_id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=True, index=True)
    active = Column(Boolean, nullable=False, default=False)
    paused = Column(Boolean, nullable=False, default=False)
    status = Column(String, nullable=False, default="idle")
    kind = Column(String, nullable=True)
    message = Column(Text, nullable=False, default="")
    percent = Column(Integer, nullable=True)
    error = Column(Text, nullable=True)
    clip_id = Column(String, nullable=True)
    updated_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))


class VideoRecord(Base):
    __tablename__ = "videos"

    id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=True, index=True)
    name = Column(String, nullable=False, default="take.mp4")
    duration = Column(Float, nullable=False, default=0.0)
    width = Column(Integer, nullable=True)
    height = Column(Integer, nullable=True)
    src_path = Column(Text, nullable=True)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))


class MomentRecord(Base):
    __tablename__ = "moments"

    id = Column(String, primary_key=True, index=True)
    video_id = Column(String, nullable=False, index=True)
    user_id = Column(String, nullable=True, index=True)
    data_json = Column(Text, nullable=False, default="{}")
    score = Column(Float, nullable=False, default=0.0)
    updated_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))


class ClipRecord(Base):
    __tablename__ = "clips"

    id = Column(String, primary_key=True, index=True)
    video_id = Column(String, nullable=False, index=True)
    user_id = Column(String, nullable=True, index=True)
    data_json = Column(Text, nullable=False, default="{}")
    updated_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))


class AdminInvite(Base):
    __tablename__ = "admin_invites"

    id = Column(String, primary_key=True, index=True)
    token_hash = Column(String, unique=True, index=True, nullable=False)
    email = Column(String, index=True, nullable=False)
    invited_by_user_id = Column(String, nullable=True)
    invited_by_email = Column(String, nullable=False, default="")
    role = Column(String, nullable=False, default="editor")  # superadmin | editor | viewer
    status = Column(String, nullable=False, default="pending")  # pending | accepted | rejected | revoked | expired
    expires_at = Column(BigInteger, nullable=False)
    responded_at = Column(BigInteger, nullable=True)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"ainv_{uuid.uuid4().hex[:10]}"


class AdminAuditLog(Base):
    __tablename__ = "admin_audit_logs"

    id = Column(String, primary_key=True, index=True)
    actor_user_id = Column(String, nullable=True, index=True)
    actor_email = Column(String, nullable=False, default="")
    action = Column(String, nullable=False, index=True)
    target_type = Column(String, nullable=False, default="")
    target_id = Column(String, nullable=False, default="")
    detail = Column(Text, nullable=False, default="")
    ip = Column(String, nullable=False, default="Unknown")
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

    @classmethod
    def new_id(cls) -> str:
        return f"alog_{uuid.uuid4().hex[:10]}"


class EditorialDnaOverride(Base):
    __tablename__ = "editorial_dna_overrides"

    section = Column(String, primary_key=True, index=True)
    content = Column(Text, nullable=False)
    updated_by = Column(String, nullable=True)
    updated_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))


class YouTubeConnection(Base):
    __tablename__ = "youtube_connections"

    user_id = Column(String, primary_key=True, index=True)
    refresh_token = Column(Text, nullable=False)
    channel_id = Column(String, nullable=True)
    channel_title = Column(String, nullable=True)
    subscriber_count = Column(BigInteger, nullable=True)
    scope = Column(Text, nullable=True)
    updated_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))


class YouTubeOAuthState(Base):
    __tablename__ = "youtube_oauth_states"

    state = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=False, index=True)
    return_origin = Column(String, nullable=True)
    expires_at = Column(BigInteger, nullable=False)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))


class EphemeralToken(Base):
    __tablename__ = "ephemeral_tokens"

    namespace = Column(String, primary_key=True, index=True)
    key = Column(String, primary_key=True, index=True)
    payload_json = Column(Text, nullable=False, default="{}")
    expires_at = Column(BigInteger, nullable=False, index=True)
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))


class PasskeyCredential(Base):
    __tablename__ = "passkey_credentials"

    credential_id = Column(String, primary_key=True, index=True)
    user_id = Column(String, nullable=False, index=True)
    public_key = Column(Text, nullable=False, default="")
    device = Column(String, nullable=False, default="Web browser")
    transports_json = Column(Text, nullable=False, default="[]")
    created_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))
    last_used_at = Column(BigInteger, nullable=False, default=lambda: int(time.time() * 1000))

