"""Authentication and user management routes."""

import base64
import json
import secrets
import threading
import time
from datetime import datetime, timezone
from urllib.parse import urlencode, urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..config import (
    AUTH_TOKEN_TTL_SECONDS,
    CORS_ORIGINS,
    FRONTEND_ORIGIN,
    GITHUB_CLIENT_ID,
    GITHUB_CLIENT_SECRET,
    GITHUB_REDIRECT_URI,
    SESSION_IDLE_TIMEOUT_SECONDS,
)
from .. import storage
from ..db import SessionLocal, get_db
from ..dependencies import SESSION_COOKIE_NAME, get_auth_claims, get_user_id, resolve_admin_role
from ..models.schemas import (
    AuthResponse,
    ChangePasswordConfirm,
    ChangePasswordRequestCode,
    ForgotPasswordRequest,
    GoogleAuthRequest,
    MessageResponse,
    ResetPasswordRequest,
    SessionItem,
    UserProfileUpdate,
    UserResponse,
    UserSignIn,
    UserSignUp,
)
from ..models.user import (
    ChatMessage,
    MindMemory,
    Notification,
    PasswordReset,
    PlaybookRule,
    PostAnalytics,
    Project,
    User,
)
from ..services import ephemeral_store, minds, notifications as notifications_service, passkeys, sessions
from ..services.email import (
    EMAIL_DEBUG_LOG_CODES,
    email_configured,
    generate_six_digit_code,
    get_last_email_error,
    send_account_deactivation_code,
    send_email_login_code,
    send_magic_login_link_email,
    send_new_device_login_email,
    send_password_reset_email,
)
from ..services.security import create_access_token, validate_password_strength

router = APIRouter()

# Ephemeral GitHub OAuth CSRF states and one-time login handoff codes (5 min TTL)
_GITHUB_STATES: dict[str, tuple[float, str]] = {}
_GITHUB_HANDOFFS: dict[str, tuple[float, dict]] = {}


def _client_ip(request: Request) -> str:
    return sessions.extract_client_ip(
        request.headers,
        request.client.host if request.client else None,
    )


def _set_session_cookie(response: Response | None, token: str) -> None:
    if response is None:
        return
    is_https = FRONTEND_ORIGIN.startswith("https://")
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_https,
        max_age=AUTH_TOKEN_TTL_SECONDS,
        path="/",
    )


def _frontend_origin_for_request(request: Request | None = None) -> str:
    if request is not None:
        origin = (request.headers.get("origin") or "").strip().rstrip("/")
        allowed = {o.rstrip("/") for o in CORS_ORIGINS if o}
        if origin and origin in allowed:
            return origin
    return FRONTEND_ORIGIN.rstrip("/")


def _notify_unrecognized_device(
    user: User,
    device: str,
    ip: str,
    location: str = "",
    request: Request | None = None,
) -> None:
    when_label = datetime.now(timezone.utc).strftime("%b %d, %Y at %H:%M UTC")
    settings_url = f"{_frontend_origin_for_request(request)}/settings"
    loc_clean = (location or "").strip()
    if loc_clean and loc_clean not in ("Unknown", "Unknown location"):
        body = f"Signed in from {device} in {loc_clean} ({ip}) on {when_label}."
    else:
        body = f"Signed in from {device} ({ip}) on {when_label}."
    notifications_service.create_notification(
        user.id,
        kind="security_login",
        title="New sign-in detected",
        body=body,
        href="/settings",
    )
    threading.Thread(
        target=send_new_device_login_email,
        kwargs={
            "to_email": user.email,
            "device": device,
            "ip": ip,
            "when_label": when_label,
            "settings_url": settings_url,
            "recipient_name": user.name,
            "recipient_picture": user.picture,
        },
        daemon=True,
    ).start()


_DEACTIVATION_GRACE_MS = 7 * 24 * 60 * 60 * 1000
_DEACTIVATION_CODES: dict[str, tuple[str, float, str]] = {}
_DEACTIVATION_VERIFIED: dict[str, float] = {}


def _permanently_delete_user(db: Session, user: User) -> None:
    user_id = user.id
    email_lower = (user.email or "").strip().lower()
    sessions.revoke_all_sessions(user_id)
    try:
        storage.delete_youtube_connection(user_id)
    except Exception:
        pass
    db.query(ChatMessage).filter(ChatMessage.user_id == user_id).delete(synchronize_session=False)
    db.query(Notification).filter(Notification.user_id == user_id).delete(synchronize_session=False)
    db.query(MindMemory).filter(MindMemory.user_id == user_id).delete(synchronize_session=False)
    db.query(PostAnalytics).filter(PostAnalytics.user_id == user_id).delete(synchronize_session=False)
    db.query(PlaybookRule).filter(PlaybookRule.user_id == user_id).delete(synchronize_session=False)
    db.query(Project).filter(Project.user_id == user_id).delete(synchronize_session=False)
    if email_lower:
        db.query(PasswordReset).filter(func.lower(PasswordReset.email) == email_lower).delete(
            synchronize_session=False
        )
    db.delete(user)
    db.commit()


def _resolve_or_purge_user(db: Session, user: User | None) -> User | None:
    if user is None:
        return None
    if user.deletion_scheduled_at is not None and int(time.time() * 1000) >= int(
        user.deletion_scheduled_at
    ):
        _permanently_delete_user(db, user)
        return None
    return user


def purge_expired_deactivated_accounts() -> int:
    """Permanently remove accounts past their 7-day deactivation grace period."""
    now_ms = int(time.time() * 1000)
    removed = 0
    with SessionLocal() as db:
        expired = (
            db.query(User)
            .filter(
                User.deletion_scheduled_at.isnot(None),
                User.deletion_scheduled_at <= now_ms,
            )
            .all()
        )
        for user in expired:
            try:
                _permanently_delete_user(db, user)
                removed += 1
            except Exception:
                db.rollback()
    return removed


def _reactivate_if_deactivated(db: Session, user: User) -> bool:
    if user.deactivated_at is not None or user.deletion_scheduled_at is not None:
        user.deactivated_at = None
        user.deletion_scheduled_at = None
        user.deactivation_reason = None
        db.commit()
        db.refresh(user)
        return True
    return False


def _find_user_by_email(db: Session, email: str) -> User | None:
    normalized = email.strip().lower()
    if not normalized:
        return None
    user = db.query(User).filter(func.lower(User.email) == normalized).first()
    return _resolve_or_purge_user(db, user)


def _ensure_existing_user_onboarded(db: Session, user: User) -> None:
    if not user.onboarded:
        user.onboarded = True
        db.commit()
        db.refresh(user)


def _ensure_not_suspended(user: User) -> None:
    if bool(getattr(user, "suspended", False)):
        reason = (getattr(user, "suspended_reason", None) or "").strip()
        detail = f"This account has been suspended. {reason}".strip() if reason else "This account has been suspended."
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=detail,
        )


def _user_response(user: User, db: Session | None = None) -> UserResponse:
    if db is not None:
        is_admin, role = resolve_admin_role(user, db)
    else:
        with SessionLocal() as tmp_db:
            is_admin, role = resolve_admin_role(user, tmp_db)
    return UserResponse(
        id=user.id,
        email=user.email,
        name=user.name,
        picture=user.picture,
        handle=user.handle,
        niche=user.niche,
        bio=user.bio,
        experience_level=(user.experience_level if user.experience_level in ("new", "intermediate", "expert") else "new"),
        subscriber_count=int(user.subscriber_count or 0),
        onboarded=bool(user.onboarded),
        auth_provider=user.auth_provider,
        role=role,
        is_admin=is_admin,
        created_at=user.created_at,
    )


def _auth_response(
    user: User,
    request: Request | None = None,
    response: Response | None = None,
) -> AuthResponse:
    _ensure_not_suspended(user)
    sid = None
    if request is not None:
        ip = _client_ip(request)
        sess, is_new_device = sessions.create_session(
            user.id,
            user_agent=request.headers.get("user-agent"),
            ip=ip,
            headers=request.headers,
        )
        sid = sess["id"]
        if is_new_device and user.email:
            _notify_unrecognized_device(
                user,
                sess["device"],
                sess["ip"],
                sess.get("location", ""),
                request=request,
            )

    token = create_access_token(user.id, session_id=sid)
    _set_session_cookie(response, token)
    profile = _user_response(user)
    return AuthResponse(user=profile, access_token=token)


@router.post("/signup", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
def signup(
    body: UserSignUp,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> AuthResponse:
    """Register a new user account with email and password.

    Validates:
      1. Duplicate email prevention: rejects if email is already registered (409 Conflict).
      2. Password strength: enforces minimum 8 chars, uppercase, lowercase, numbers, and symbols.
    """
    email = body.email.strip().lower()
    if not email or "@" not in email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid email address is required.",
        )

    # 1. Check password strength (length, uppercase, lowercase, numbers, symbols)
    valid, message = validate_password_strength(body.password)
    if not valid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=message,
        )

    # 2. Check for existing account with the same email
    existing = db.query(User).filter(User.email == email).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account already exists with this email address. Please sign in instead.",
        )

    # Determine user display name
    name = body.name.strip() if body.name else email.split("@")[0].replace(".", " ").title()

    user = User(
        id=User.new_id(),
        email=email,
        name=name or "Creator",
        auth_provider="local",
        created_at=int(time.time() * 1000),
    )
    user.set_password(body.password)

    db.add(user)
    db.commit()
    db.refresh(user)

    return _auth_response(user, request, response)


@router.post("/signin", response_model=AuthResponse)
def signin(
    body: UserSignIn,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> AuthResponse:
    """Sign in with email and password."""
    email = body.email.strip().lower()
    user = _find_user_by_email(db, email)

    if not user or not user.check_password(body.password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    _ensure_not_suspended(user)
    _reactivate_if_deactivated(db, user)
    _ensure_existing_user_onboarded(db, user)
    return _auth_response(user, request, response)


@router.post("/google", response_model=AuthResponse)
def google_auth(
    body: GoogleAuthRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> AuthResponse:
    """Authenticate or register a user via Google Sign-In."""
    email = body.email.strip().lower()
    if not email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Google profile must include a valid email.",
        )

    user = _find_user_by_email(db, email)

    if user:
        _ensure_not_suspended(user)
        # Existing user: update avatar if newly available and skip onboarding
        changed = False
        if body.picture and not user.picture:
            user.picture = body.picture
            changed = True
        if not user.onboarded:
            user.onboarded = True
            changed = True
        if user.deactivated_at is not None or user.deletion_scheduled_at is not None:
            user.deactivated_at = None
            user.deletion_scheduled_at = None
            user.deactivation_reason = None
            changed = True
        if changed:
            db.commit()
            db.refresh(user)
    else:
        # Create new user from Google profile
        user = User(
            id=body.sub or User.new_id(),
            email=email,
            name=body.name or email.split("@")[0].title(),
            picture=body.picture,
            auth_provider="google",
            created_at=int(time.time() * 1000),
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    return _auth_response(user, request, response)


@router.post("/logout", response_model=MessageResponse)
def logout(
    response: Response,
    claims: dict = Depends(get_auth_claims),
) -> MessageResponse:
    """Revoke the current server-side session and clear the session cookie."""
    user_id = str(claims["sub"])
    sid = claims.get("sid")
    if sid:
        sessions.revoke_session(user_id, str(sid))
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return MessageResponse(message="Signed out.")


@router.get("/session")
def get_session_status(
    claims: dict = Depends(get_auth_claims),
    db: Session = Depends(get_db),
) -> dict:
    """Validate active session (also enforces inactivity timeout) and return profile."""
    user_id = str(claims["sub"])
    user = _resolve_or_purge_user(db, db.query(User).filter(User.id == user_id).first())
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")
    if user.deactivated_at is not None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Account is deactivated. Sign in to reactivate.",
        )
    _ensure_not_suspended(user)
    return {
        "user": _user_response(user, db).model_dump(by_alias=True),
        "idleTimeoutSeconds": SESSION_IDLE_TIMEOUT_SECONDS,
    }


@router.patch("/profile", response_model=UserResponse)
def update_profile(
    body: UserProfileUpdate,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> UserResponse:
    """Update profile & onboarding details (name, handle/username, niche, bio, onboarded)."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")
    if body.name is not None:
        cleaned = body.name.strip()
        if cleaned:
            user.name = cleaned
    if body.email is not None:
        cleaned_email = body.email.strip().lower()
        if not cleaned_email or "@" not in cleaned_email:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A valid email address is required.",
            )
        if cleaned_email != user.email.strip().lower():
            existing = _find_user_by_email(db, cleaned_email)
            if existing and existing.id != user.id:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="That email address is already in use.",
                )
            user.email = cleaned_email
    if body.picture is not None:
        if body.picture == "":
            user.picture = None
        elif len(body.picture) > 600_000:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Profile photo is too large.",
            )
        else:
            user.picture = body.picture
    if body.handle is not None:
        user.handle = body.handle.strip()
    if body.niche is not None:
        user.niche = body.niche.strip()
    if body.bio is not None:
        user.bio = body.bio.strip()
    if body.experience_level is not None:
        user.experience_level = body.experience_level
    if body.subscriber_count is not None:
        yt_conn = storage.get_youtube_connection(user.id)
        if yt_conn and yt_conn.get("subscriberCount") is not None:
            user.subscriber_count = max(0, int(yt_conn["subscriberCount"]))
        else:
            user.subscriber_count = max(0, int(body.subscriber_count))
    if body.onboarded is not None:
        user.onboarded = bool(body.onboarded)
    db.commit()
    db.refresh(user)
    if body.niche is not None or body.bio is not None:
        parts = []
        if user.niche and user.niche.strip():
            parts.append(f"Creator niche: {user.niche.strip()}")
        if user.bio and user.bio.strip():
            parts.append(f"Creator bio and goals: {user.bio.strip()}")
        if parts:
            minds.add_persistent_memory(
                content="\n".join(parts),
                category="context",
                key="creator_profile",
                user_id=user.id,
            )
        else:
            db.query(MindMemory).filter(
                MindMemory.user_id == user.id,
                MindMemory.key == "creator_profile",
            ).delete(synchronize_session=False)
            db.commit()
    try:
        from . import analytics as analytics_routes
        for key in [k for k in analytics_routes._ANALYTICS_CACHE if k.startswith(f"{user_id}:")]:
            analytics_routes._ANALYTICS_CACHE.pop(key, None)
    except Exception:
        pass
    return _user_response(user, db)


class _DeactivateRequestCodeBody(BaseModel):
    reason: str = ""


class _DeactivateVerifyCodeBody(BaseModel):
    code: str


class _DeactivateConfirmBody(BaseModel):
    code: str | None = None
    reason: str | None = None


@router.post("/account/deactivate/request-code", response_model=MessageResponse)
def request_deactivation_code(
    body: _DeactivateRequestCodeBody,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> MessageResponse:
    """Step 1: email a 6-digit OTP code to verify account deactivation."""
    reason = body.reason.strip()
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    _DEACTIVATION_VERIFIED.pop(user.id, None)
    ephemeral_store.delete("deactivation_verified", user.id, db=db)
    code = generate_six_digit_code()
    ephemeral_store.put(
        "deactivation_otp",
        user.id,
        {"code": code, "reason": reason[:500]},
        15 * 60,
        db=db,
    )
    _DEACTIVATION_CODES[user.id] = (code, time.time() + 15 * 60, reason[:500])

    sent = send_account_deactivation_code(
        user.email,
        code,
        recipient_name=user.name,
        recipient_picture=user.picture,
    )
    if not sent:
        ephemeral_store.delete("deactivation_otp", user.id, db=db)
        _DEACTIVATION_CODES.pop(user.id, None)
        if not email_configured() and not EMAIL_DEBUG_LOG_CODES:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Email delivery is not configured on the server yet.",
            )
        reason = get_last_email_error()
        detail = f"Verification email could not be sent. {reason}".strip()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=detail,
        )
    return MessageResponse(message=f"Verification code sent to {user.email}.")


@router.post("/account/deactivate/verify-code", response_model=MessageResponse)
def verify_deactivation_code(
    body: _DeactivateVerifyCodeBody,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> MessageResponse:
    """Verify the 6-digit deactivation OTP before collecting the exit reason."""
    code = body.code.strip()
    shared = ephemeral_store.get("deactivation_otp", user_id, db=db)
    if shared and shared.get("code"):
        stored_code = str(shared["code"])
        if not secrets.compare_digest(stored_code, code):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid or expired verification code.",
            )
        ephemeral_store.delete("deactivation_otp", user_id, db=db)
        ephemeral_store.put(
            "deactivation_verified",
            user_id,
            {"reason": str(shared.get("reason") or "")},
            15 * 60,
            db=db,
        )
        _DEACTIVATION_CODES.pop(user_id, None)
        _DEACTIVATION_VERIFIED[user_id] = time.time() + 15 * 60
        return MessageResponse(message="Verification code confirmed.")

    entry = _DEACTIVATION_CODES.get(user_id)
    if not entry:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired verification code.",
        )
    stored_code, expires_at, _stored_reason = entry
    if time.time() > expires_at or not secrets.compare_digest(stored_code, code):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired verification code.",
        )

    _DEACTIVATION_CODES.pop(user_id, None)
    _DEACTIVATION_VERIFIED[user_id] = time.time() + 15 * 60
    return MessageResponse(message="Verification code confirmed.")


@router.post("/account/deactivate/confirm", response_model=MessageResponse)
def confirm_account_deactivation(
    body: _DeactivateConfirmBody,
    response: Response,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> MessageResponse:
    """Step 2: after OTP verification, record reason and schedule deletion in 7 days."""
    now_ts = time.time()
    shared_verified = ephemeral_store.get("deactivation_verified", user_id, db=db)
    verified_expires = _DEACTIVATION_VERIFIED.get(user_id)
    has_verified = shared_verified is not None or (
        verified_expires is not None and now_ts <= verified_expires
    )
    stored_reason = str(shared_verified.get("reason") or "") if shared_verified else ""

    if not has_verified:
        code = (body.code or "").strip()
        shared_otp = ephemeral_store.get("deactivation_otp", user_id, db=db)
        if shared_otp and shared_otp.get("code"):
            stored_code = str(shared_otp["code"])
            stored_reason = str(shared_otp.get("reason") or "")
            if not code or not secrets.compare_digest(stored_code, code):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Verification expired. Please request a new code.",
                )
        else:
            entry = _DEACTIVATION_CODES.get(user_id)
            if not entry:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Verification expired. Please request a new code.",
                )
            stored_code, expires_at, stored_reason = entry
            if now_ts > expires_at or not code or not secrets.compare_digest(stored_code, code):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Verification expired. Please request a new code.",
                )

    reason = (body.reason or stored_reason or "").strip()
    if not reason:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please select a reason for deactivating your account.",
        )

    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    ephemeral_store.delete("deactivation_verified", user_id, db=db)
    ephemeral_store.delete("deactivation_otp", user_id, db=db)
    _DEACTIVATION_VERIFIED.pop(user_id, None)
    _DEACTIVATION_CODES.pop(user_id, None)
    now_ms = int(now_ts * 1000)
    user.deactivated_at = now_ms
    user.deletion_scheduled_at = now_ms + _DEACTIVATION_GRACE_MS
    user.deactivation_reason = reason[:500]
    db.commit()

    sessions.revoke_all_sessions(user_id)
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return MessageResponse(
        message="Account deactivated. It will be permanently deleted in 7 days unless you sign back in."
    )


@router.delete("/account", response_model=MessageResponse)
def deactivate_account(
    response: Response,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> MessageResponse:
    """Soft-deactivate the account for 7 days before permanent deletion."""
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    now_ms = int(time.time() * 1000)
    user.deactivated_at = now_ms
    user.deletion_scheduled_at = now_ms + _DEACTIVATION_GRACE_MS
    db.commit()

    sessions.revoke_all_sessions(user_id)
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return MessageResponse(
        message="Account deactivated. It will be permanently deleted in 7 days unless you sign back in."
    )


@router.post("/forgot-password", response_model=MessageResponse)
def forgot_password(body: ForgotPasswordRequest, db: Session = Depends(get_db)) -> MessageResponse:
    """Send a 6-digit verification code to the user's email address.

    Requires the user to input and confirm their email address first.
    """
    email = body.email.strip().lower()
    confirm_email = body.confirm_email.strip().lower()

    if not email or "@" not in email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid email address is required.",
        )

    # Prompt verification: confirm both email inputs match
    if email != confirm_email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The email addresses you entered do not match. Please verify and confirm your email address.",
        )

    # Check if an account exists with this email address
    user = db.query(User).filter(User.email == email).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No account found with this email address. Please check your email or sign up.",
        )

    # Generate 6-digit verification code
    code = generate_six_digit_code()
    expires_at = int(time.time() * 1000) + (15 * 60 * 1000)  # 15 minutes validity

    # Invalidate any previous unused codes for this email
    db.query(PasswordReset).filter(
        PasswordReset.email == email,
        PasswordReset.used == False,
    ).update({"used": True})

    reset_record = PasswordReset(
        id=PasswordReset.new_id(),
        email=email,
        code=code,
        expires_at=expires_at,
        used=False,
        created_at=int(time.time() * 1000),
    )
    db.add(reset_record)
    db.commit()

    # Dispatch email through configured provider.
    if not send_password_reset_email(email, code):
        reason = get_last_email_error()
        detail = (
            f"Password reset email could not be sent. {reason}"
            if reason
            else "Password reset email could not be sent. Check the email provider settings."
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=detail,
        )

    return MessageResponse(
        message=f"A 6-digit verification code has been sent to {email}. It will expire in 15 minutes."
    )


@router.post("/reset-password", response_model=MessageResponse)
def reset_password(body: ResetPasswordRequest, db: Session = Depends(get_db)) -> MessageResponse:
    """Verify the 6-digit code and reset the user's password."""
    email = body.email.strip().lower()
    code = body.code.strip()

    if not email or "@" not in email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid email address is required.",
        )

    if len(code) != 6 or not code.isdigit():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Verification code must be a 6-digit number.",
        )

    # Check that verification code exists, is unused, and has not expired
    now = int(time.time() * 1000)
    reset_entry = (
        db.query(PasswordReset)
        .filter(
            PasswordReset.email == email,
            PasswordReset.code == code,
            PasswordReset.used == False,
            PasswordReset.expires_at > now,
        )
        .order_by(PasswordReset.created_at.desc())
        .first()
    )

    if not reset_entry:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired verification code. Please request a new code.",
        )

    # Validate new password strength
    valid, message = validate_password_strength(body.new_password)
    if not valid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=message,
        )

    # Find user and update password
    user = db.query(User).filter(User.email == email).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User account not found.",
        )

    user.set_password(body.new_password)
    reset_entry.used = True
    db.commit()

    return MessageResponse(
        message="Your password has been reset successfully. Please sign in with your new password."
    )


@router.get("/sessions", response_model=list[SessionItem])
def list_user_sessions(
    request: Request,
    claims: dict = Depends(get_auth_claims),
) -> list[SessionItem]:
    """List active devices where this user is currently signed in."""
    user_id = str(claims["sub"])
    current_sid = claims.get("sid")
    rows = sessions.list_sessions(
        user_id,
        current_sid=current_sid,
        current_headers=request.headers,
    )
    # If the user signed in before session tracking was enabled (legacy JWT
    # without a `sid`), include their current browser so they see this device.
    if not any(r["current"] for r in rows):
        now_ms = int(time.time() * 1000)
        iat_ms = int(claims.get("iat") or 0) * 1000 or now_ms
        device_label, device_type = sessions.parse_device_info(
            request.headers.get("user-agent"),
            request.headers,
        )
        location, display_ip = sessions.resolve_location(
            _client_ip(request),
            request.headers,
        )
        rows.insert(
            0,
            {
                "id": "current",
                "device": device_label,
                "deviceType": device_type,
                "location": location,
                "ip": display_ip,
                "createdAt": iat_ms,
                "lastActiveAt": now_ms,
                "current": True,
            },
        )
    return [SessionItem.model_validate(r) for r in rows]


@router.delete("/sessions/{session_id}", response_model=MessageResponse)
def revoke_user_session(
    session_id: str,
    response: Response,
    claims: dict = Depends(get_auth_claims),
) -> MessageResponse:
    """Sign out a specific device session."""
    user_id = str(claims["sub"])
    current_sid = str(claims.get("sid") or "")
    if session_id == "current":
        sessions.revoke_all_sessions(user_id)
        response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
        return MessageResponse(message="Signed out of this device.")
    if not sessions.revoke_session(user_id, session_id):
        raise HTTPException(status_code=404, detail="Session not found.")
    if current_sid and session_id == current_sid:
        response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return MessageResponse(message="Device signed out.")


@router.post("/sessions/sign-out-all", response_model=MessageResponse)
def sign_out_all_devices(
    response: Response,
    user_id: str = Depends(get_user_id),
) -> MessageResponse:
    """Revoke every active session for this user across all devices."""
    sessions.revoke_all_sessions(user_id)
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return MessageResponse(message="Signed out of all devices.")


@router.post("/change-password/request", response_model=MessageResponse)
def request_password_change_code(
    body: ChangePasswordRequestCode,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> MessageResponse:
    """Step 1 of password change: verify the user's current (former) password,
    then email a 6-digit verification code to their registered email address.
    """
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User account not found.")

    if not user.password_hash:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This account signs in with Google and does not have a local password.",
        )

    if not user.check_password(body.current_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )

    email = user.email.strip().lower()
    code = generate_six_digit_code()
    expires_at = int(time.time() * 1000) + (15 * 60 * 1000)

    db.query(PasswordReset).filter(
        PasswordReset.email == email,
        PasswordReset.used == False,
    ).update({"used": True})

    db.add(
        PasswordReset(
            id=PasswordReset.new_id(),
            email=email,
            code=code,
            expires_at=expires_at,
            used=False,
            created_at=int(time.time() * 1000),
        )
    )
    db.commit()

    if not send_password_reset_email(email, code):
        reason = get_last_email_error()
        detail = (
            f"Verification email could not be sent. {reason}"
            if reason
            else "Verification email could not be sent. Please check email settings."
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=detail,
        )

    return MessageResponse(
        message=f"A 6-digit verification code was sent to {email}. Enter it below with your new password."
    )


@router.post("/change-password/confirm", response_model=MessageResponse)
def confirm_password_change(
    body: ChangePasswordConfirm,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> MessageResponse:
    """Step 2 of password change: verify the emailed 6-digit code and save the
    confirmed new password.
    """
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User account not found.")

    if body.new_password != body.confirm_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password and confirm password do not match.",
        )

    code = body.code.strip()
    if len(code) != 6 or not code.isdigit():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Verification code must be a 6-digit number.",
        )

    valid, message = validate_password_strength(body.new_password)
    if not valid:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=message)

    email = user.email.strip().lower()
    now = int(time.time() * 1000)
    reset_entry = (
        db.query(PasswordReset)
        .filter(
            PasswordReset.email == email,
            PasswordReset.code == code,
            PasswordReset.used == False,
            PasswordReset.expires_at > now,
        )
        .order_by(PasswordReset.created_at.desc())
        .first()
    )
    if not reset_entry:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired verification code. Please request a new code.",
        )

    user.set_password(body.new_password)
    reset_entry.used = True
    db.commit()

    return MessageResponse(message="Your password has been updated successfully.")


# --- GitHub OAuth ----------------------------------------------------------

@router.get("/github/status")
def github_oauth_status() -> dict:
    return {"configured": bool(GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET)}


def _safe_next_path(raw: str | None) -> str:
    val = (raw or "").strip()
    if val and val.startswith("/") and not val.startswith("//"):
        return val
    return ""


def _resolve_github_redirect_uri(return_origin: str) -> str:
    configured = (GITHUB_REDIRECT_URI or "").strip()
    is_local = configured.startswith("http://127.0.0.1") or configured.startswith("http://localhost")
    if configured and not is_local:
        return configured
    if return_origin.startswith("https://"):
        return f"{return_origin.rstrip('/')}/api/auth/github/callback"
    return configured


@router.get("/github/start")
def github_oauth_start(
    request: Request,
    mode: str = "signin",
    next: str | None = None,
    db: Session = Depends(get_db),
) -> dict:
    if not (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="GitHub sign-in is not configured yet. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in backend/.env.",
        )
    state = secrets.token_urlsafe(24)
    return_path = "/signup" if mode == "signup" else "/signin"
    return_origin = _frontend_origin_for_request(request)
    redirect_uri = _resolve_github_redirect_uri(return_origin)
    safe_next = _safe_next_path(next)
    ephemeral_store.put(
        "github_state",
        state,
        {
            "returnPath": return_path,
            "returnOrigin": return_origin,
            "redirectUri": redirect_uri,
            "next": safe_next,
        },
        300,
        db=db,
    )

    params = urlencode(
        {
            "client_id": GITHUB_CLIENT_ID,
            "redirect_uri": redirect_uri,
            "scope": "read:user user:email",
            "state": state,
        }
    )
    return {"authUrl": f"https://github.com/login/oauth/authorize?{params}"}


@router.get("/github/callback")
def github_oauth_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    db: Session = Depends(get_db),
) -> RedirectResponse:
    shared_state = ephemeral_store.pop("github_state", state, db=db) if state else None
    return_path = str(shared_state.get("returnPath") or "/signin") if shared_state else "/signin"
    return_origin = (
        str(shared_state.get("returnOrigin") or "").strip().rstrip("/")
        if shared_state
        else ""
    ) or FRONTEND_ORIGIN.rstrip("/")
    redirect_uri = (
        str(shared_state.get("redirectUri") or "").strip()
        if shared_state
        else ""
    ) or GITHUB_REDIRECT_URI
    safe_next = _safe_next_path(shared_state.get("next") if shared_state else None)
    frontend_auth = f"{return_origin}{return_path}"
    if error == "access_denied":
        return RedirectResponse(f"{frontend_auth}?github_error=cancelled")
    if error:
        return RedirectResponse(f"{frontend_auth}?github_error=oauth_error")
    if not code or not state:
        return RedirectResponse(f"{frontend_auth}?github_error=cancelled")
    if not shared_state:
        return RedirectResponse(f"{frontend_auth}?github_error=expired")

    try:
        with httpx.Client(timeout=15) as client:
            token_resp = client.post(
                "https://github.com/login/oauth/access_token",
                headers={"Accept": "application/json"},
                data={
                    "client_id": GITHUB_CLIENT_ID,
                    "client_secret": GITHUB_CLIENT_SECRET,
                    "code": code,
                    "redirect_uri": redirect_uri,
                },
            )
            token_data = token_resp.json()
            gh_token = token_data.get("access_token")
            if not gh_token:
                return RedirectResponse(f"{frontend_auth}?github_error=token_failed")

            gh_headers = {
                "Authorization": f"Bearer {gh_token}",
                "Accept": "application/vnd.github+json",
            }
            profile_resp = client.get("https://api.github.com/user", headers=gh_headers)
            profile = profile_resp.json()
            email = (profile.get("email") or "").strip().lower()
            if not email:
                emails_resp = client.get("https://api.github.com/user/emails", headers=gh_headers)
                if emails_resp.status_code == 200:
                    emails = emails_resp.json() or []
                    primary = next(
                        (e for e in emails if e.get("primary") and e.get("verified")),
                        None,
                    ) or next((e for e in emails if e.get("verified")), None)
                    if primary and primary.get("email"):
                        email = str(primary["email"]).strip().lower()
            if not email:
                return RedirectResponse(f"{frontend_auth}?github_error=no_email")

            name = (profile.get("name") or profile.get("login") or email.split("@")[0]).strip()
            avatar = profile.get("avatar_url")
    except Exception:
        return RedirectResponse(f"{frontend_auth}?github_error=network")

    user = _find_user_by_email(db, email)
    if user:
        changed = False
        if avatar and not user.picture:
            user.picture = avatar
            changed = True
        if not user.onboarded:
            user.onboarded = True
            changed = True
        if user.deactivated_at is not None or user.deletion_scheduled_at is not None:
            user.deactivated_at = None
            user.deletion_scheduled_at = None
            user.deactivation_reason = None
            changed = True
        if changed:
            db.commit()
            db.refresh(user)
    else:
        user = User(
            id=f"gh_{profile.get('id')}" if profile.get("id") else User.new_id(),
            email=email,
            name=name or "Creator",
            picture=avatar,
            auth_provider="github",
            created_at=int(time.time() * 1000),
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    if bool(getattr(user, "suspended", False)):
        return RedirectResponse(f"{frontend_auth}?github_error=suspended")

    auth_res = _auth_response(user, request)
    handoff = secrets.token_urlsafe(24)
    ephemeral_store.put(
        "github_handoff",
        handoff,
        {"payload": auth_res.model_dump(by_alias=True)},
        180,
        db=db,
    )
    redirect_params: dict[str, str] = {"github_code": handoff}
    if safe_next:
        redirect_params["next"] = safe_next
    return RedirectResponse(f"{frontend_auth}?{urlencode(redirect_params)}")


class _GitHubExchangeBody(BaseModel):
    code: str


@router.post("/github/exchange", response_model=AuthResponse)
def github_oauth_exchange(
    body: _GitHubExchangeBody,
    response: Response,
    db: Session = Depends(get_db),
) -> AuthResponse:
    entry = ephemeral_store.pop("github_handoff", body.code, db=db)
    if not entry or not entry.get("payload"):
        raise HTTPException(status_code=400, detail="GitHub sign-in link expired. Please try again.")
    payload = entry["payload"]
    _set_session_cookie(response, payload["accessToken"])
    return AuthResponse.model_validate(payload)


# --- Passkey (WebAuthn) Authentication -------------------------------------

def _rp_id_from_request(request: Request) -> str:
    origin = request.headers.get("origin") or FRONTEND_ORIGIN
    host = urlparse(origin).hostname or "localhost"
    return "localhost" if host in {"127.0.0.1", "localhost"} else host


def _decode_client_data(client_data_b64: str) -> dict:
    padded = client_data_b64 + "=" * (-len(client_data_b64) % 4)
    return json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))


class _PasskeyRegisterVerify(BaseModel):
    credentialId: str
    publicKey: str = ""
    clientDataJSON: str
    transports: list[str] = []


class _PasskeyLoginOptionsBody(BaseModel):
    email: str | None = None


class _PasskeyLoginVerify(BaseModel):
    credentialId: str
    clientDataJSON: str


@router.get("/passkey/status")
def passkey_status(
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> dict:
    items = passkeys.list_user_passkeys(user_id, db=db)
    return {
        "hasPasskey": len(items) > 0,
        "count": len(items),
        "devices": [
            {"device": p.get("device"), "createdAt": p.get("createdAt")}
            for p in items
        ],
    }


@router.post("/passkey/register/options")
def passkey_register_options(
    request: Request,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> dict:
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    challenge = passkeys.issue_challenge("register", user_id=user.id, db=db)
    existing = passkeys.list_user_passkeys(user.id, db=db)
    return {
        "challenge": challenge,
        "rp": {"name": "Encore", "id": _rp_id_from_request(request)},
        "user": {
            "id": base64.urlsafe_b64encode(user.id.encode("utf-8")).rstrip(b"=").decode("ascii"),
            "name": user.email,
            "displayName": user.name or user.email,
        },
        "pubKeyCredParams": [
            {"type": "public-key", "alg": -7},
            {"type": "public-key", "alg": -257},
        ],
        "timeout": 60000,
        "attestation": "none",
        "authenticatorSelection": {
            "authenticatorAttachment": "platform",
            "residentKey": "preferred",
            "userVerification": "preferred",
        },
        "excludeCredentials": [
            {"id": p["credentialId"], "type": "public-key"} for p in existing
        ],
    }


@router.post("/passkey/register/verify", response_model=MessageResponse)
def passkey_register_verify(
    body: _PasskeyRegisterVerify,
    request: Request,
    user_id: str = Depends(get_user_id),
    db: Session = Depends(get_db),
) -> MessageResponse:
    try:
        client_data = _decode_client_data(body.clientDataJSON)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid passkey payload.")

    if client_data.get("type") != "webauthn.create":
        raise HTTPException(status_code=400, detail="Unexpected passkey ceremony type.")

    challenge = str(client_data.get("challenge") or "")
    if not passkeys.consume_challenge(challenge, "register", expected_user_id=user_id, db=db):
        raise HTTPException(status_code=400, detail="Passkey challenge expired or invalid.")

    passkeys.save_passkey(
        user_id=user_id,
        credential_id=body.credentialId,
        public_key=body.publicKey,
        device=sessions.parse_device(request.headers.get("user-agent")),
        transports=body.transports,
        db=db,
    )
    return MessageResponse(message="Passkey registered for this device.")


@router.post("/passkey/login/options")
def passkey_login_options(
    body: _PasskeyLoginOptionsBody,
    request: Request,
    db: Session = Depends(get_db),
) -> dict:
    challenge = passkeys.issue_challenge("login", db=db)
    allow_credentials: list[dict] = []
    if body.email:
        user = _find_user_by_email(db, body.email)
        if user:
            allow_credentials = [
                {"id": p["credentialId"], "type": "public-key"}
                for p in passkeys.list_user_passkeys(user.id, db=db)
            ]
    return {
        "challenge": challenge,
        "rpId": _rp_id_from_request(request),
        "timeout": 60000,
        "userVerification": "preferred",
        "allowCredentials": allow_credentials,
    }


@router.post("/passkey/login/verify", response_model=AuthResponse)
def passkey_login_verify(
    body: _PasskeyLoginVerify,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> AuthResponse:
    try:
        client_data = _decode_client_data(body.clientDataJSON)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid passkey assertion.")

    if client_data.get("type") != "webauthn.get":
        raise HTTPException(status_code=400, detail="Unexpected passkey ceremony type.")

    challenge = str(client_data.get("challenge") or "")
    if not passkeys.consume_challenge(challenge, "login", db=db):
        raise HTTPException(status_code=400, detail="Passkey challenge expired or invalid.")

    cred = passkeys.find_by_credential_id(body.credentialId, db=db)
    if not cred:
        raise HTTPException(status_code=401, detail="Passkey not recognized on this account.")

    user = _resolve_or_purge_user(db, db.query(User).filter(User.id == cred["userId"]).first())
    if not user:
        raise HTTPException(status_code=404, detail="User account not found.")

    _ensure_not_suspended(user)
    _reactivate_if_deactivated(db, user)
    passkeys.touch_passkey(body.credentialId, db=db)
    return _auth_response(user, request, response)


# ---------------------------------------------------------------------------
# Passwordless email sign-in / sign-up via 6-digit verification code
# ---------------------------------------------------------------------------
_EMAIL_LOGIN_CODES: dict[str, tuple[str, float]] = {}


class _EmailCodeRequest(BaseModel):
    email: str


class _EmailCodeVerify(BaseModel):
    email: str
    code: str


@router.post("/email/request-code", response_model=MessageResponse)
def request_email_code(body: _EmailCodeRequest, db: Session = Depends(get_db)) -> MessageResponse:
    email = body.email.strip().lower()
    if not email or "@" not in email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid email address is required.",
        )

    code = generate_six_digit_code()
    ephemeral_store.put("email_login_otp", email, {"code": code}, 15 * 60, db=db)
    _EMAIL_LOGIN_CODES[email] = (code, time.time() + 15 * 60)

    sent = send_email_login_code(email, code)
    if not sent:
        ephemeral_store.delete("email_login_otp", email, db=db)
        _EMAIL_LOGIN_CODES.pop(email, None)
        if not email_configured() and not EMAIL_DEBUG_LOG_CODES:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Email delivery is not configured on the server yet.",
            )
        reason = get_last_email_error()
        detail = f"Verification email could not be sent. {reason}".strip()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=detail,
        )

    return MessageResponse(message=f"We sent a 6-digit code to {email}.")


@router.post("/email/verify-code", response_model=AuthResponse)
def verify_email_code(
    body: _EmailCodeVerify,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> AuthResponse:
    email = body.email.strip().lower()
    code = body.code.strip()

    shared = ephemeral_store.get("email_login_otp", email, db=db)
    if shared and shared.get("code"):
        if not secrets.compare_digest(str(shared["code"]), code):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid or expired verification code.",
            )
        ephemeral_store.delete("email_login_otp", email, db=db)
        _EMAIL_LOGIN_CODES.pop(email, None)
    else:
        entry = _EMAIL_LOGIN_CODES.get(email)
        if not entry:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid or expired verification code.",
            )
        stored_code, expires_at = entry
        if time.time() > expires_at or not secrets.compare_digest(stored_code, code):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid or expired verification code.",
            )
        _EMAIL_LOGIN_CODES.pop(email, None)

    user = _find_user_by_email(db, email)
    if user:
        _ensure_not_suspended(user)
        _reactivate_if_deactivated(db, user)
        _ensure_existing_user_onboarded(db, user)
    else:
        display_name = email.split("@")[0].replace(".", " ").replace("_", " ").title() or "Creator"
        user = User(
            id=User.new_id(),
            email=email,
            name=display_name,
            auth_provider="email",
            onboarded=False,
            created_at=int(time.time() * 1000),
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    return _auth_response(user, request, response)


# ---------------------------------------------------------------------------
# Passwordless email sign-in / sign-up via secure single-use magic link
# ---------------------------------------------------------------------------
_MAGIC_LINK_TOKENS: dict[str, tuple[str, float]] = {}


class _MagicLinkRequest(BaseModel):
    email: str


class _MagicLinkVerify(BaseModel):
    token: str


@router.post("/email/magic-link", response_model=MessageResponse)
def request_magic_link(
    body: _MagicLinkRequest,
    request: Request,
    db: Session = Depends(get_db),
) -> MessageResponse:
    email = body.email.strip().lower()
    if not email or "@" not in email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A valid email address is required.",
        )

    token = secrets.token_urlsafe(32)
    ephemeral_store.put("magic_link", token, {"email": email}, 15 * 60, db=db)
    _MAGIC_LINK_TOKENS[token] = (email, time.time() + 15 * 60)

    login_url = f"{_frontend_origin_for_request(request)}/signin?magic_token={token}"
    sent = send_magic_login_link_email(email, login_url)
    if not sent:
        ephemeral_store.delete("magic_link", token, db=db)
        _MAGIC_LINK_TOKENS.pop(token, None)
        if not email_configured() and not EMAIL_DEBUG_LOG_CODES:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Email delivery is not configured on the server yet.",
            )
        reason = get_last_email_error()
        detail = f"Sign-in link email could not be sent. {reason}".strip()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=detail,
        )

    return MessageResponse(message=f"We sent a secure sign-in link to {email}.")


@router.post("/email/magic-link/verify", response_model=AuthResponse)
def verify_magic_link(
    body: _MagicLinkVerify,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
) -> AuthResponse:
    token = body.token.strip()
    shared = ephemeral_store.pop("magic_link", token, db=db)
    if shared and shared.get("email"):
        email = str(shared["email"])
        _MAGIC_LINK_TOKENS.pop(token, None)
    else:
        entry = _MAGIC_LINK_TOKENS.pop(token, None)
        if not entry:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="This sign-in link is invalid or has expired. Please request a new one.",
            )
        email, expires_at = entry
        if time.time() > expires_at:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="This sign-in link is invalid or has expired. Please request a new one.",
            )

    user = _find_user_by_email(db, email)
    if user:
        _ensure_not_suspended(user)
        _reactivate_if_deactivated(db, user)
        _ensure_existing_user_onboarded(db, user)
    else:
        display_name = email.split("@")[0].replace(".", " ").replace("_", " ").title() or "Creator"
        user = User(
            id=User.new_id(),
            email=email,
            name=display_name,
            auth_provider="email",
            onboarded=False,
            created_at=int(time.time() * 1000),
        )
        db.add(user)
        db.commit()
        db.refresh(user)

    return _auth_response(user, request, response)

