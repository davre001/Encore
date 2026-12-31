"""Admin operations API: step-up auth, role-based access (Super admin / Editor / Viewer),
team invites, platform analytics, users, jobs, live-editable AI/Editorial DNA, storage, and audit logs.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import time
from typing import Literal, Optional
from urllib.parse import urlparse

from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel
from sqlalchemy import func, text
from sqlalchemy.orm import Session

from .. import storage
from ..config import (
    ADMIN_EMAILS,
    ADMIN_INVITE_TTL_HOURS,
    CORS_ORIGINS,
    DATA_DIR,
    FRONTEND_ORIGIN,
    GEMINI_MODEL_TEXT,
    GEMINI_MODEL_VIDEO,
    UPLOAD_DIR,
    capabilities,
)
from ..db import SessionLocal, engine, get_db
from ..dependencies import (
    ADMIN_COOKIE_NAME,
    ROLE_LABELS,
    extract_admin_stepup_claims,
    get_optional_user,
    is_main_admin_email,
    normalize_admin_role,
    require_admin_roles,
    require_admin_user,
    require_admin_verified,
    resolve_admin_role,
)
from ..models.user import (
    AdminAuditLog,
    AdminInvite,
    ClipRecord,
    Notification,
    PostAnalytics,
    Project,
    ProjectProgress,
    User,
    UserSession,
    VideoRecord,
)
from ..services import (
    editorial_dna,
    email as email_service,
    ephemeral_store,
    notifications as notifications_service,
    passkeys,
    playbook,
    sessions,
)
from ..services.security import create_admin_stepup_token

router = APIRouter()

AdminRoleLiteral = Literal["superadmin", "editor", "viewer"]

# Ephemeral admin step-up OTP codes: user_id -> (code, expires_at_ts, requested_at_ts)
_ADMIN_OTP_CODES: dict[str, tuple[str, float, float]] = {}


def _hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _client_ip(request: Request) -> str:
    return sessions.extract_client_ip(
        request.headers,
        request.client.host if request.client else None,
    )


def _invite_base_url(request: Request) -> str:
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    allowed = {o.rstrip("/") for o in CORS_ORIGINS if o}
    if origin and origin in allowed:
        return origin
    return FRONTEND_ORIGIN.rstrip("/")


def _set_admin_cookie(response: Response, token: str) -> None:
    is_https = FRONTEND_ORIGIN.startswith("https://")
    response.set_cookie(
        key=ADMIN_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_https,
        max_age=30 * 60,
        path="/",
    )


def _rp_id_from_request(request: Request) -> str:
    origin = request.headers.get("origin") or FRONTEND_ORIGIN
    host = urlparse(origin).hostname or "localhost"
    return "localhost" if host in {"127.0.0.1", "localhost"} else host


def _decode_client_data(client_data_b64: str) -> dict:
    padded = client_data_b64 + "=" * (-len(client_data_b64) % 4)
    return json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))


def record_audit(
    db: Session,
    *,
    actor: User | None,
    actor_email: str = "",
    action: str,
    target_type: str = "",
    target_id: str = "",
    detail: str = "",
    request: Request | None = None,
) -> None:
    try:
        db.add(
            AdminAuditLog(
                id=AdminAuditLog.new_id(),
                actor_user_id=actor.id if actor else None,
                actor_email=(actor.email if actor else actor_email) or "",
                action=action,
                target_type=target_type,
                target_id=target_id,
                detail=detail[:1000],
                ip=_client_ip(request) if request is not None else "Unknown",
                created_at=int(time.time() * 1000),
            )
        )
        db.commit()
    except Exception:
        db.rollback()


def sync_bootstrap_admins() -> None:
    """Promote ADMIN_EMAILS accounts to superadmin and normalize legacy role values."""
    try:
        with SessionLocal() as db:
            dirty = False
            users = db.query(User).all()
            for user in users:
                email = (user.email or "").strip().lower()
                if getattr(user, "role", None) is None:
                    user.role = "user"
                    dirty = True
                if getattr(user, "suspended", None) is None:
                    user.suspended = False
                    dirty = True
                if email in ADMIN_EMAILS and user.role != "superadmin":
                    user.role = "superadmin"
                    dirty = True
                elif user.role == "admin":
                    user.role = "editor"
                    dirty = True
            for inv in db.query(AdminInvite).all():
                if not getattr(inv, "role", None) or inv.role == "admin":
                    inv.role = "editor"
                    dirty = True
            if dirty:
                db.commit()
    except Exception:
        pass


def _dir_size_bytes(path: str) -> int:
    total = 0
    if not path or not os.path.isdir(path):
        return 0
    for root, _dirs, files in os.walk(path):
        for fname in files:
            fpath = os.path.join(root, fname)
            try:
                total += os.path.getsize(fpath)
            except OSError:
                continue
    return total


def _database_size_bytes(db: Session) -> int:
    try:
        bind = db.get_bind()
        dialect = bind.dialect.name
        if dialect == "postgresql":
            try:
                size = db.execute(text("SELECT pg_database_size(current_database())")).scalar()
                if size is not None:
                    return int(size)
            except Exception:
                db.rollback()
                size = db.execute(
                    text("SELECT COALESCE(SUM(pg_total_relation_size(relid)), 0) FROM pg_catalog.pg_statio_user_tables")
                ).scalar()
                return int(size or 0)
        elif dialect == "sqlite":
            db_file = bind.url.database
            if db_file and db_file != ":memory:" and os.path.isfile(db_file):
                return int(os.path.getsize(db_file))
    except Exception:
        pass
    return 0


def _issue_stepup_response(
    *,
    response: Response,
    user: User,
    claims: dict,
    method: str,
    db: Session,
    request: Request,
    audit_action: str,
) -> dict:
    sid = claims.get("sid")
    token, expires_at_ms = create_admin_stepup_token(
        user.id,
        session_id=str(sid) if sid else None,
        method=method,
    )
    _set_admin_cookie(response, token)
    record_audit(
        db,
        actor=user,
        action=audit_action,
        target_type="admin_session",
        target_id=user.id,
        detail=f"Verified admin session via {method}.",
        request=request,
    )
    return {
        "verified": True,
        "adminToken": token,
        "verifiedUntil": expires_at_ms,
        "method": method,
    }


class _AdminTestEmailBody(BaseModel):
    email: Optional[str] = None


@router.post("/email/test")
def admin_test_email(
    body: _AdminTestEmailBody,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    actor: User = ctx["user"]
    target = (body.email or actor.email or "").strip().lower()
    if not target or "@" not in target:
        raise HTTPException(status_code=400, detail="Enter a valid recipient email address.")
    sent = email_service.send_test_email(target)
    provider = email_service.get_last_email_provider() if sent else None
    error = None if sent else email_service.get_last_email_error()
    record_audit(
        db,
        actor=actor,
        action="admin_email_test",
        target_type="email",
        target_id=target,
        detail=(
            f"Test email sent via {provider}."
            if sent
            else f"Test email failed: {error or 'unknown error'}"
        ),
        request=request,
    )
    return {
        "sent": sent,
        "to": target,
        "provider": provider,
        "error": error,
    }


# --- Step-up verification endpoints ----------------------------------------


@router.get("/auth/status")
def admin_auth_status(
    request: Request,
    ctx: dict = Depends(require_admin_user),
    db: Session = Depends(get_db),
) -> dict:
    user: User = ctx["user"]
    sid = ctx["claims"].get("sid")
    step_claims = extract_admin_stepup_claims(request, user.id, str(sid) if sid else None)
    user_passkeys = passkeys.list_user_passkeys(user.id, db=db)
    return {
        "isAdmin": True,
        "role": ctx["role"],
        "roleLabel": ROLE_LABELS.get(ctx["role"], ctx["role"]),
        "isMainAdmin": ctx["is_main_admin"],
        "permissions": ctx["permissions"],
        "verified": step_claims is not None,
        "verifiedUntil": int(step_claims["exp"]) * 1000 if step_claims else None,
        "method": step_claims.get("method") if step_claims else None,
        "hasPasskey": len(user_passkeys) > 0,
        "email": user.email,
    }


class _AdminOtpVerifyBody(BaseModel):
    code: str


@router.post("/auth/otp/request")
def admin_otp_request(
    ctx: dict = Depends(require_admin_user),
    db: Session = Depends(get_db),
) -> dict:
    user: User = ctx["user"]
    now = time.time()
    prev_shared = ephemeral_store.get("admin_stepup_otp", user.id, db=db)
    prev_mem = _ADMIN_OTP_CODES.get(user.id)
    prev_requested_at = (
        float(prev_shared.get("requestedAt") or 0)
        if prev_shared
        else (float(prev_mem[2]) if prev_mem else 0.0)
    )
    if prev_requested_at and now - prev_requested_at < 15:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Please wait a few seconds before requesting another code.",
        )

    code = email_service.generate_six_digit_code()
    ephemeral_store.put(
        "admin_stepup_otp",
        user.id,
        {"code": code, "requestedAt": now},
        10 * 60,
        db=db,
    )
    _ADMIN_OTP_CODES[user.id] = (code, now + 10 * 60, now)
    sent = email_service.send_admin_stepup_code(
        user.email,
        code,
        recipient_name=user.name,
        recipient_picture=user.picture,
    )
    if not sent:
        ephemeral_store.delete("admin_stepup_otp", user.id, db=db)
        _ADMIN_OTP_CODES.pop(user.id, None)
        reason = email_service.get_last_email_error()
        detail = (
            f"Could not send verification email to {user.email}. {reason}"
            if reason
            else f"Could not send verification email to {user.email}. Check SMTP settings."
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=detail,
        )
    return {"message": f"Verification code sent to {user.email}."}


@router.post("/auth/otp/verify")
def admin_otp_verify(
    body: _AdminOtpVerifyBody,
    request: Request,
    response: Response,
    ctx: dict = Depends(require_admin_user),
    db: Session = Depends(get_db),
) -> dict:
    user: User = ctx["user"]
    code = (body.code or "").strip()
    shared = ephemeral_store.get("admin_stepup_otp", user.id, db=db)
    stored_code = ""
    if shared and shared.get("code"):
        stored_code = str(shared["code"])
    else:
        entry = _ADMIN_OTP_CODES.get(user.id)
        if not entry or time.time() > entry[1]:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid or expired verification code.",
            )
        stored_code = entry[0]
    if not code or not secrets.compare_digest(stored_code, code):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired verification code.",
        )
    ephemeral_store.delete("admin_stepup_otp", user.id, db=db)
    _ADMIN_OTP_CODES.pop(user.id, None)
    return _issue_stepup_response(
        response=response,
        user=user,
        claims=ctx["claims"],
        method="otp",
        db=db,
        request=request,
        audit_action="admin_stepup_otp",
    )


@router.post("/auth/passkey/options")
def admin_passkey_options(
    request: Request,
    ctx: dict = Depends(require_admin_user),
    db: Session = Depends(get_db),
) -> dict:
    user: User = ctx["user"]
    items = passkeys.list_user_passkeys(user.id, db=db)
    if not items:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No passkey is registered on this account yet. Use Email OTP instead.",
        )
    challenge = passkeys.issue_challenge("admin_stepup", user_id=user.id, db=db)
    return {
        "challenge": challenge,
        "rpId": _rp_id_from_request(request),
        "timeout": 60000,
        "userVerification": "preferred",
        "allowCredentials": [
            {"id": p["credentialId"], "type": "public-key"} for p in items
        ],
    }


class _AdminPasskeyVerifyBody(BaseModel):
    credentialId: str
    clientDataJSON: str


@router.post("/auth/passkey/verify")
def admin_passkey_verify(
    body: _AdminPasskeyVerifyBody,
    request: Request,
    response: Response,
    ctx: dict = Depends(require_admin_user),
    db: Session = Depends(get_db),
) -> dict:
    user: User = ctx["user"]
    try:
        client_data = _decode_client_data(body.clientDataJSON)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid passkey assertion.")
    if client_data.get("type") != "webauthn.get":
        raise HTTPException(status_code=400, detail="Unexpected passkey ceremony type.")
    challenge = str(client_data.get("challenge") or "")
    if not passkeys.consume_challenge(challenge, "admin_stepup", expected_user_id=user.id, db=db):
        raise HTTPException(status_code=400, detail="Passkey challenge expired or invalid.")
    cred = passkeys.find_by_credential_id(body.credentialId, db=db)
    if not cred or cred.get("userId") != user.id:
        raise HTTPException(status_code=403, detail="Passkey does not belong to this admin account.")
    passkeys.touch_passkey(body.credentialId, db=db)
    return _issue_stepup_response(
        response=response,
        user=user,
        claims=ctx["claims"],
        method="passkey",
        db=db,
        request=request,
        audit_action="admin_stepup_passkey",
    )


@router.post("/auth/lock")
def admin_lock(
    request: Request,
    response: Response,
    ctx: dict = Depends(require_admin_user),
    db: Session = Depends(get_db),
) -> dict:
    response.delete_cookie(key=ADMIN_COOKIE_NAME, path="/")
    record_audit(
        db,
        actor=ctx["user"],
        action="admin_locked",
        target_type="admin_session",
        target_id=ctx["user"].id,
        detail="Manually locked admin session.",
        request=request,
    )
    return {"locked": True}


# --- Admin invitation public/recipient endpoints ---------------------------


def _resolve_invite_by_token(db: Session, raw_token: str) -> Optional[AdminInvite]:
    cleaned = (raw_token or "").strip()
    if not cleaned:
        return None
    token_hash = _hash_token(cleaned)
    invite = db.query(AdminInvite).filter(AdminInvite.token_hash == token_hash).first()
    if not invite:
        return None
    now_ms = int(time.time() * 1000)
    if invite.status == "pending" and int(invite.expires_at or 0) <= now_ms:
        invite.status = "expired"
        db.commit()
        db.refresh(invite)
    return invite


@router.get("/invites/inspect")
def inspect_admin_invite(
    token: str = Query(...),
    db: Session = Depends(get_db),
) -> dict:
    invite = _resolve_invite_by_token(db, token)
    if not invite:
        return {
            "valid": False,
            "status": "invalid",
            "email": "",
            "role": "editor",
            "roleLabel": ROLE_LABELS["editor"],
            "invitedByEmail": "",
            "expiresAt": 0,
            "createdAt": 0,
        }
    role = normalize_admin_role(getattr(invite, "role", "editor"))
    return {
        "valid": invite.status == "pending",
        "status": invite.status,
        "email": invite.email,
        "role": role,
        "roleLabel": ROLE_LABELS.get(role, role),
        "invitedByEmail": invite.invited_by_email,
        "expiresAt": int(invite.expires_at or 0),
        "createdAt": int(invite.created_at or 0),
    }


class _InviteRespondBody(BaseModel):
    token: str
    decision: Literal["accept", "reject"]


@router.post("/invites/respond")
def respond_admin_invite(
    body: _InviteRespondBody,
    request: Request,
    current_user: Optional[User] = Depends(get_optional_user),
    db: Session = Depends(get_db),
) -> dict:
    invite = _resolve_invite_by_token(db, body.token)
    if not invite:
        raise HTTPException(status_code=404, detail="This admin invitation link is invalid.")
    if invite.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"This invitation has already been {invite.status}.",
        )

    now_ms = int(time.time() * 1000)
    assigned_role = normalize_admin_role(getattr(invite, "role", "editor"))

    if body.decision == "reject":
        invite.status = "rejected"
        invite.responded_at = now_ms
        db.commit()
        record_audit(
            db,
            actor=current_user,
            actor_email=current_user.email if current_user else invite.email,
            action="admin_invite_rejected",
            target_type="admin_invite",
            target_id=invite.id,
            detail=f"{invite.email} rejected {ROLE_LABELS.get(assigned_role, assigned_role)} invitation.",
            request=request,
        )
        if invite.invited_by_user_id:
            notifications_service.create_notification(
                invite.invited_by_user_id,
                kind="info",
                title="Admin invitation rejected",
                body=f"{invite.email} declined your {ROLE_LABELS.get(assigned_role, assigned_role)} invitation.",
                href="/admin",
            )
        return {"status": "rejected", "role": "user", "message": "You have rejected the admin invitation."}

    if not current_user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Please sign in with the invited email address to accept admin access.",
        )
    if (current_user.email or "").strip().lower() != (invite.email or "").strip().lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"You are signed in as {current_user.email}. Sign in as {invite.email} to accept this invitation.",
        )
    if bool(getattr(current_user, "suspended", False)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Suspended accounts cannot accept admin access.",
        )

    if is_main_admin_email(current_user.email):
        current_user.role = "superadmin"
    else:
        current_user.role = assigned_role
    invite.status = "accepted"
    invite.responded_at = now_ms
    db.commit()

    record_audit(
        db,
        actor=current_user,
        action="admin_invite_accepted",
        target_type="admin_invite",
        target_id=invite.id,
        detail=f"{current_user.email} accepted {ROLE_LABELS.get(current_user.role, current_user.role)} access.",
        request=request,
    )
    if invite.invited_by_user_id:
        notifications_service.create_notification(
            invite.invited_by_user_id,
            kind="info",
            title="Admin invitation accepted",
            body=f"{current_user.email} accepted {ROLE_LABELS.get(current_user.role, current_user.role)} access.",
            href="/admin",
        )
    return {
        "status": "accepted",
        "role": current_user.role,
        "message": f"{ROLE_LABELS.get(current_user.role, current_user.role)} access accepted. You can now open the Admin Console.",
    }


# --- Admin team management (Super admin only) ------------------------------


@router.get("/team")
def admin_team(
    _ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    users = db.query(User).order_by(User.created_at.asc()).all()
    admins = []
    for u in users:
        is_adm, role = resolve_admin_role(u, db)
        if is_adm:
            admins.append(
                {
                    "id": u.id,
                    "email": u.email,
                    "name": u.name,
                    "picture": u.picture,
                    "role": role,
                    "roleLabel": ROLE_LABELS.get(role, role),
                    "isMainAdmin": is_main_admin_email(u.email),
                    "createdAt": int(u.created_at or 0),
                }
            )

    now_ms = int(time.time() * 1000)
    invites_rows = (
        db.query(AdminInvite).order_by(AdminInvite.created_at.desc()).limit(50).all()
    )
    invites = []
    dirty = False
    for inv in invites_rows:
        if inv.status == "pending" and int(inv.expires_at or 0) <= now_ms:
            inv.status = "expired"
            dirty = True
        inv_role = normalize_admin_role(getattr(inv, "role", "editor"))
        invites.append(
            {
                "id": inv.id,
                "email": inv.email,
                "role": inv_role,
                "roleLabel": ROLE_LABELS.get(inv_role, inv_role),
                "invitedByEmail": inv.invited_by_email,
                "status": inv.status,
                "expiresAt": int(inv.expires_at or 0),
                "respondedAt": int(inv.responded_at) if inv.responded_at else None,
                "createdAt": int(inv.created_at or 0),
            }
        )
    if dirty:
        db.commit()

    return {"admins": admins, "invites": invites}


class _AdminInviteCreateBody(BaseModel):
    email: str
    role: AdminRoleLiteral = "editor"


@router.post("/team/invite")
def invite_admin(
    body: _AdminInviteCreateBody,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    actor: User = ctx["user"]
    email = (body.email or "").strip().lower()
    role = normalize_admin_role(body.role)
    role_label = ROLE_LABELS.get(role, role)

    if not email or "@" not in email:
        raise HTTPException(status_code=400, detail="Enter a valid email address.")
    if email == (actor.email or "").strip().lower() or is_main_admin_email(email):
        raise HTTPException(status_code=400, detail="That email already has main Super admin access.")

    existing_user = db.query(User).filter(func.lower(User.email) == email).first()
    if existing_user:
        already_admin, _ = resolve_admin_role(existing_user, db)
        if already_admin:
            raise HTTPException(status_code=409, detail="That user already has admin access. Change their role in the table below.")

    db.query(AdminInvite).filter(
        func.lower(AdminInvite.email) == email,
        AdminInvite.status == "pending",
    ).update({"status": "revoked"}, synchronize_session=False)

    raw_token = secrets.token_urlsafe(32)
    now_ms = int(time.time() * 1000)
    expires_at = now_ms + ADMIN_INVITE_TTL_HOURS * 3600 * 1000
    invite = AdminInvite(
        id=AdminInvite.new_id(),
        token_hash=_hash_token(raw_token),
        email=email,
        invited_by_user_id=actor.id,
        invited_by_email=actor.email,
        role=role,
        status="pending",
        expires_at=expires_at,
        created_at=now_ms,
    )
    db.add(invite)
    db.commit()
    db.refresh(invite)

    invite_url = f"{_invite_base_url(request)}/admin/invite?token={raw_token}"
    sent = email_service.send_admin_invite_email(
        to_email=email,
        inviter_email=actor.email,
        invite_url=invite_url,
        role_label=role_label,
        expires_hours=ADMIN_INVITE_TTL_HOURS,
    )
    email_err = email_service.get_last_email_error() if not sent else ""
    if existing_user:
        notifications_service.create_notification(
            existing_user.id,
            kind="info",
            title=f"Admin invitation ({role_label})",
            body=f"{actor.email} invited you to become an Encore {role_label}. Review the invitation link to accept or reject.",
            href=f"/admin/invite?token={raw_token}",
        )

    record_audit(
        db,
        actor=actor,
        action="admin_invite_sent",
        target_type="admin_invite",
        target_id=invite.id,
        detail=f"Invited {email} as {role_label} (email_sent={sent}{' err=' + email_err if email_err else ''}).",
        request=request,
    )

    payload: dict = {
        "invite": {
            "id": invite.id,
            "email": invite.email,
            "role": role,
            "roleLabel": role_label,
            "invitedByEmail": invite.invited_by_email,
            "status": invite.status,
            "expiresAt": int(invite.expires_at),
            "respondedAt": None,
            "createdAt": int(invite.created_at),
        },
        "emailSent": sent,
        "message": (
            f"Invitation email sent to {email} ({role_label})."
            if sent
            else f"Invitation created for {email} ({role_label}), but email delivery failed: {email_err or 'Check SMTP settings.'}"
        ),
    }
    if not sent:
        payload["emailError"] = email_err
        payload["inviteUrl"] = invite_url
    return payload


class _AdminRoleUpdateBody(BaseModel):
    role: AdminRoleLiteral


@router.patch("/team/{target_user_id}/role")
def update_admin_role(
    target_user_id: str,
    body: _AdminRoleUpdateBody,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    target = db.query(User).filter(User.id == target_user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")
    if is_main_admin_email(target.email):
        raise HTTPException(status_code=400, detail="The main Super admin role cannot be changed.")

    is_adm, old_role = resolve_admin_role(target, db)
    if not is_adm:
        raise HTTPException(status_code=400, detail="User does not currently hold admin access.")

    new_role = normalize_admin_role(body.role)
    target.role = new_role
    latest_inv = (
        db.query(AdminInvite)
        .filter(
            func.lower(AdminInvite.email) == (target.email or "").strip().lower(),
            AdminInvite.status == "accepted",
        )
        .order_by(AdminInvite.responded_at.desc())
        .first()
    )
    if latest_inv:
        latest_inv.role = new_role
    db.commit()

    record_audit(
        db,
        actor=ctx["user"],
        action="admin_role_updated",
        target_type="user",
        target_id=target.id,
        detail=f"Changed {target.email} role from {ROLE_LABELS.get(old_role, old_role)} to {ROLE_LABELS.get(new_role, new_role)}.",
        request=request,
    )
    return {
        "status": "ok",
        "userId": target.id,
        "role": new_role,
        "roleLabel": ROLE_LABELS.get(new_role, new_role),
    }


@router.delete("/team/invites/{invite_id}")
def revoke_admin_invite(
    invite_id: str,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    invite = db.query(AdminInvite).filter(AdminInvite.id == invite_id).first()
    if not invite:
        raise HTTPException(status_code=404, detail="Invitation not found.")
    if invite.status == "pending":
        invite.status = "revoked"
        db.commit()
    record_audit(
        db,
        actor=ctx["user"],
        action="admin_invite_revoked",
        target_type="admin_invite",
        target_id=invite.id,
        detail=f"Revoked admin invitation for {invite.email}.",
        request=request,
    )
    return {"status": "revoked", "id": invite.id}


@router.delete("/team/{target_user_id}")
def remove_admin(
    target_user_id: str,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    target = db.query(User).filter(User.id == target_user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")
    target_email = (target.email or "").strip().lower()
    if is_main_admin_email(target_email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The main Super admin cannot be removed.",
        )

    target.role = "user"
    db.query(AdminInvite).filter(
        func.lower(AdminInvite.email) == target_email,
        AdminInvite.status.in_(["pending", "accepted"]),
    ).update({"status": "revoked"}, synchronize_session=False)
    db.commit()

    record_audit(
        db,
        actor=ctx["user"],
        action="admin_removed",
        target_type="user",
        target_id=target.id,
        detail=f"Removed admin access from {target.email}.",
        request=request,
    )
    return {"status": "removed", "userId": target.id, "email": target.email}


# --- Overview & platform analytics (All admin roles) -----------------------


@router.get("/overview")
def admin_overview(
    _ctx: dict = Depends(require_admin_verified),
    db: Session = Depends(get_db),
) -> dict:
    now_dt = datetime.now(timezone.utc)
    days_since_sunday = (now_dt.weekday() + 1) % 7
    week_start_dt = now_dt.replace(hour=0, minute=0, second=0, microsecond=0)
    week_start_ms = int(week_start_dt.timestamp() * 1000) - (days_since_sunday * 24 * 60 * 60 * 1000)

    users = db.query(User).all()
    total_users = len(users)
    deactivated_users = sum(1 for u in users if u.deactivated_at is not None)
    suspended_users = sum(1 for u in users if bool(getattr(u, "suspended", False)))

    recent_session_users = {
        row[0]
        for row in db.query(UserSession.user_id)
        .filter(UserSession.last_active_at >= week_start_ms)
        .distinct()
        .all()
    }
    active_users_7d = len(recent_session_users)

    total_projects = db.query(func.count(Project.id)).scalar() or 0
    total_videos = db.query(func.count(VideoRecord.id)).scalar() or 0
    posts_rows = db.query(PostAnalytics).order_by(PostAnalytics.created_at.asc()).all()

    total_views = sum(int(p.views or 0) for p in posts_rows)
    hits = sum(1 for p in posts_rows if p.verdict == "hit")
    mids = sum(1 for p in posts_rows if p.verdict == "mid")
    flops = sum(1 for p in posts_rows if p.verdict == "flop")
    concluded = hits + mids + flops
    hit_rate = round((hits / concluded) * 100, 1) if concluded > 0 else 0.0

    caps = capabilities()
    caps["email"] = email_service.email_capabilities()
    caps["databaseDialect"] = engine.dialect.name
    caps["instanceId"] = (
        os.getenv("RENDER_INSTANCE_ID") or os.getenv("HOSTNAME") or f"pid-{os.getpid()}"
    ).strip()
    try:
        caps["workers"] = max(1, int(os.getenv("WEB_CONCURRENCY", "1") or "1"))
    except ValueError:
        caps["workers"] = 1

    posts_payload = [
        {
            "id": p.id,
            "userId": p.user_id,
            "day": p.day,
            "title": p.title,
            "views": int(p.views or 0),
            "likes": int(p.likes or 0),
            "comments": int(p.comments or 0),
            "verdict": p.verdict if p.verdict in ("hit", "mid", "flop") else "mid",
            "publishedAt": int(p.created_at or 0),
        }
        for p in posts_rows
    ]
    signups_payload = [{"createdAt": int(u.created_at or 0)} for u in users]

    return {
        "capabilities": caps,
        "totals": {
            "totalUsers": total_users,
            "activeUsers7d": active_users_7d,
            "deactivatedUsers": deactivated_users,
            "suspendedUsers": suspended_users,
            "totalProjects": int(total_projects),
            "totalVideos": int(total_videos),
            "totalPosts": len(posts_rows),
            "totalViews": total_views,
            "hits": hits,
            "mids": mids,
            "flops": flops,
            "hitRate": hit_rate,
            "storageBytes": _dir_size_bytes(UPLOAD_DIR) + _dir_size_bytes(DATA_DIR) + _database_size_bytes(db),
        },
        "posts": posts_payload,
        "signups": signups_payload,
    }


# --- Users & sessions (Super admin + Editor read; Super admin mutate) ------


@router.get("/users")
def admin_users(
    q: str = Query(default=""),
    _ctx: dict = Depends(require_admin_roles("superadmin", "editor")),
    db: Session = Depends(get_db),
) -> dict:
    needle = (q or "").strip().lower()
    users = db.query(User).order_by(User.created_at.desc()).all()

    project_counts = dict(
        db.query(Project.user_id, func.count(Project.id))
        .group_by(Project.user_id)
        .all()
    )
    post_counts = dict(
        db.query(PostAnalytics.user_id, func.count(PostAnalytics.id))
        .group_by(PostAnalytics.user_id)
        .all()
    )
    session_counts = dict(
        db.query(UserSession.user_id, func.count(UserSession.id))
        .filter(UserSession.revoked == False)
        .group_by(UserSession.user_id)
        .all()
    )
    yt_by_user = {
        str(c.get("userId")): c
        for c in storage.list_youtube_connections()
        if c.get("userId")
    }

    rows = []
    for u in users:
        yt = yt_by_user.get(u.id) or {}
        channel_title = yt.get("channelTitle") or ""
        if needle:
            hay = f"{u.email} {u.name} {u.niche or ''} {channel_title}".lower()
            if needle not in hay:
                continue
        is_adm, role = resolve_admin_role(u, db)
        rows.append(
            {
                "id": u.id,
                "email": u.email,
                "name": u.name,
                "picture": u.picture,
                "niche": u.niche or "",
                "experienceLevel": u.experience_level or "new",
                "subscriberCount": int(u.subscriber_count or 0),
                "role": role,
                "roleLabel": ROLE_LABELS.get(role, role) if is_adm else "Creator",
                "isAdmin": is_adm,
                "isMainAdmin": is_main_admin_email(u.email),
                "youtubeConnected": bool(yt.get("refreshToken")),
                "youtubeChannelTitle": channel_title or None,
                "projectCount": int(project_counts.get(u.id, 0)),
                "postCount": int(post_counts.get(u.id, 0)),
                "activeSessionCount": int(session_counts.get(u.id, 0)),
                "deactivatedAt": int(u.deactivated_at) if u.deactivated_at else None,
                "deletionScheduledAt": int(u.deletion_scheduled_at) if u.deletion_scheduled_at else None,
                "suspended": bool(getattr(u, "suspended", False)),
                "suspendedReason": getattr(u, "suspended_reason", None),
                "authProvider": u.auth_provider,
                "createdAt": int(u.created_at or 0),
            }
        )
    return {"users": rows, "total": len(rows)}


@router.post("/users/{target_user_id}/revoke-sessions")
def admin_revoke_user_sessions(
    target_user_id: str,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    target = db.query(User).filter(User.id == target_user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")
    sessions.revoke_all_sessions(target.id)
    target.sessions_revoked_before = int(time.time())
    db.commit()
    record_audit(
        db,
        actor=ctx["user"],
        action="user_sessions_revoked",
        target_type="user",
        target_id=target.id,
        detail=f"Revoked all sessions for {target.email}.",
        request=request,
    )
    return {"status": "ok", "userId": target.id}


@router.post("/users/{target_user_id}/reactivate")
def admin_reactivate_user(
    target_user_id: str,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    target = db.query(User).filter(User.id == target_user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")
    target.deactivated_at = None
    target.deletion_scheduled_at = None
    target.deactivation_reason = None
    db.commit()
    record_audit(
        db,
        actor=ctx["user"],
        action="user_reactivated",
        target_type="user",
        target_id=target.id,
        detail=f"Reactivated account {target.email}.",
        request=request,
    )
    return {"status": "ok", "userId": target.id}


class _SuspendBody(BaseModel):
    suspended: bool
    reason: str = ""


@router.post("/users/{target_user_id}/suspend")
def admin_suspend_user(
    target_user_id: str,
    body: _SuspendBody,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    target = db.query(User).filter(User.id == target_user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="User not found.")
    if is_main_admin_email(target.email):
        raise HTTPException(status_code=400, detail="The main Super admin cannot be suspended.")
    target.suspended = bool(body.suspended)
    target.suspended_reason = (body.reason or "").strip()[:300] if body.suspended else None
    if body.suspended:
        sessions.revoke_all_sessions(target.id)
        target.sessions_revoked_before = int(time.time())
    db.commit()
    record_audit(
        db,
        actor=ctx["user"],
        action="user_suspended" if body.suspended else "user_unsuspended",
        target_type="user",
        target_id=target.id,
        detail=f"{'Suspended' if body.suspended else 'Unsuspended'} {target.email}. {target.suspended_reason or ''}".strip(),
        request=request,
    )
    return {"status": "ok", "userId": target.id, "suspended": bool(target.suspended)}


# --- Jobs & pipeline monitor (All read; Super admin + Editor clear) --------


@router.get("/jobs")
def admin_jobs(
    _ctx: dict = Depends(require_admin_verified),
    db: Session = Depends(get_db),
) -> dict:
    jobs: list[dict] = []
    error_types: dict[str, int] = {}

    for row in storage.list_analysis_statuses():
        stage = str(row.get("stage") or "unknown")
        err_type = row.get("errorType")
        if err_type:
            error_types[str(err_type)] = error_types.get(str(err_type), 0) + 1
        jobs.append(
            {
                "kind": "analysis",
                "id": str(row.get("videoId") or ""),
                "stage": stage,
                "message": str(row.get("message") or ""),
                "progress": row.get("progress"),
                "errorType": err_type,
                "done": bool(row.get("done")),
                "updatedAt": int(row.get("updatedAt") or 0),
            }
        )

    for row in storage.list_caption_jobs():
        stage = str(row.get("stage") or "unknown")
        jobs.append(
            {
                "kind": "caption",
                "id": str(row.get("clipId") or ""),
                "stage": stage,
                "message": str(row.get("message") or ""),
                "progress": row.get("progress"),
                "errorType": "error" if stage == "error" else None,
                "done": bool(row.get("done")),
                "updatedAt": int(row.get("updatedAt") or 0),
            }
        )

    for row in storage.list_publish_jobs():
        stage = str(row.get("stage") or "unknown")
        jobs.append(
            {
                "kind": "publish",
                "id": str(row.get("clipId") or ""),
                "stage": stage,
                "message": str(row.get("message") or ""),
                "progress": row.get("progress"),
                "errorType": "error" if stage == "error" else None,
                "done": bool(row.get("done")),
                "updatedAt": int(row.get("updatedAt") or 0),
            }
        )

    for prog in db.query(ProjectProgress).order_by(ProjectProgress.updated_at.desc()).limit(50).all():
        jobs.append(
            {
                "kind": "progress",
                "id": prog.project_id,
                "stage": prog.status,
                "message": prog.message or "",
                "progress": prog.percent,
                "errorType": "error" if prog.status == "error" else None,
                "done": not prog.active and prog.status in ("idle", "success", "error"),
                "updatedAt": int(prog.updated_at or 0),
            }
        )

    jobs.sort(key=lambda j: j["updatedAt"], reverse=True)
    running = sum(1 for j in jobs if not j["done"] and j["stage"] not in ("error", "empty", "idle"))
    failed = sum(1 for j in jobs if j["stage"] == "error")
    completed = sum(1 for j in jobs if j["stage"] in ("complete", "success"))
    return {
        "jobs": jobs[:120],
        "summary": {
            "total": len(jobs),
            "running": running,
            "completed": completed,
            "failed": failed,
            "errorTypes": error_types,
        },
    }


class _ClearJobBody(BaseModel):
    kind: Literal["analysis", "caption", "publish", "progress"]
    id: str


@router.post("/jobs/clear")
def admin_clear_job(
    body: _ClearJobBody,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin", "editor")),
    db: Session = Depends(get_db),
) -> dict:
    if body.kind == "analysis":
        storage.save_analysis_status(body.id, {"stage": "error", "message": "Cleared by admin.", "done": True})
    elif body.kind == "caption":
        storage.save_caption_job(body.id, {"stage": "error", "message": "Cleared by admin.", "done": True, "progress": 100})
    elif body.kind == "publish":
        storage.save_publish_job(body.id, {"stage": "error", "message": "Cleared by admin.", "done": True})
    elif body.kind == "progress":
        row = db.query(ProjectProgress).filter(ProjectProgress.project_id == body.id).first()
        if row:
            row.active = False
            row.paused = False
            row.status = "idle"
            row.message = "Cleared by admin."
            row.updated_at = int(time.time() * 1000)
            db.commit()
    record_audit(
        db,
        actor=ctx["user"],
        action="job_cleared",
        target_type=body.kind,
        target_id=body.id,
        detail=f"Cleared {body.kind} job {body.id}.",
        request=request,
    )
    return {"status": "ok"}


# --- AI & live-editable Editorial DNA (All read; Super admin + Editor edit) -


@router.get("/ai")
def admin_ai(
    _ctx: dict = Depends(require_admin_verified),
    db: Session = Depends(get_db),
) -> dict:
    posts_rows = db.query(PostAnalytics).all()
    hits = sum(1 for p in posts_rows if p.verdict == "hit")
    mids = sum(1 for p in posts_rows if p.verdict == "mid")
    flops = sum(1 for p in posts_rows if p.verdict == "flop")
    lessons = playbook.get_ai_lessons(limit=50)
    caps = capabilities()
    dna_prompts, dna_meta = editorial_dna.get_all_prompts()
    return {
        "models": {
            "text": GEMINI_MODEL_TEXT,
            "video": GEMINI_MODEL_VIDEO,
            "geminiEnabled": caps["gemini"],
            "mindsEnabled": caps["minds"],
        },
        "verdicts": {"hits": hits, "mids": mids, "flops": flops},
        "aiLessons": lessons,
        "editorialDna": dna_prompts,
        "editorialDnaMeta": dna_meta,
    }


class _DnaUpdateBody(BaseModel):
    content: str


@router.put("/ai/dna/{section}")
def admin_update_dna(
    section: str,
    body: _DnaUpdateBody,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin", "editor")),
    db: Session = Depends(get_db),
) -> dict:
    if section not in editorial_dna.DNA_SECTIONS:
        raise HTTPException(status_code=404, detail="Unknown Editorial DNA section.")
    try:
        saved = editorial_dna.save_prompt(
            section,
            body.content,
            updated_by=ctx["user"].email,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    record_audit(
        db,
        actor=ctx["user"],
        action="ai_dna_updated",
        target_type="editorial_dna",
        target_id=section,
        detail=f"Updated Editorial DNA '{section}' prompt ({len(saved['content'])} chars) and synced live with AI.",
        request=request,
    )
    prompts, meta = editorial_dna.get_all_prompts()
    return {
        "status": "ok",
        "section": section,
        "editorialDna": prompts,
        "editorialDnaMeta": meta,
    }


@router.delete("/ai/dna/{section}")
def admin_reset_dna(
    section: str,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin", "editor")),
    db: Session = Depends(get_db),
) -> dict:
    if section not in editorial_dna.DNA_SECTIONS:
        raise HTTPException(status_code=404, detail="Unknown Editorial DNA section.")
    editorial_dna.reset_prompt(section)
    record_audit(
        db,
        actor=ctx["user"],
        action="ai_dna_reset",
        target_type="editorial_dna",
        target_id=section,
        detail=f"Reset Editorial DNA '{section}' prompt to built-in default.",
        request=request,
    )
    prompts, meta = editorial_dna.get_all_prompts()
    return {
        "status": "ok",
        "section": section,
        "editorialDna": prompts,
        "editorialDnaMeta": meta,
    }


@router.delete("/ai/lessons/{index}")
def admin_delete_ai_lesson(
    index: int,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin", "editor")),
    db: Session = Depends(get_db),
) -> dict:
    lessons = playbook.get_ai_lessons(limit=100)
    if index < 0 or index >= len(lessons):
        raise HTTPException(status_code=404, detail="Lesson not found.")
    removed = lessons.pop(index)
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        path = os.path.join(DATA_DIR, "ai_lessons.json")
        tmp = f"{path}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(lessons, fh, indent=2)
        os.replace(tmp, path)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Failed to update lessons: {exc}") from exc
    record_audit(
        db,
        actor=ctx["user"],
        action="ai_lesson_deleted",
        target_type="ai_lesson",
        target_id=str(index),
        detail=f"Deleted AI lesson: {removed[:160]}",
        request=request,
    )
    return {"status": "ok", "aiLessons": lessons}


# --- Storage & media cleanup -----------------------------------------------


def _scan_storage(db: Session) -> dict:
    referenced_basenames: set[str] = set()
    for row in db.query(VideoRecord.src_path).all():
        if row[0]:
            referenced_basenames.add(os.path.basename(row[0]))
    for v in storage.list_videos():
        if v.get("srcPath"):
            referenced_basenames.add(os.path.basename(str(v["srcPath"])))
    for row in db.query(ClipRecord.data_json).all():
        try:
            data = json.loads(row[0] or "{}")
            if data.get("renderPath"):
                referenced_basenames.add(os.path.basename(str(data["renderPath"])))
        except Exception:
            continue
    for c in storage.list_all_clips():
        if c.get("renderPath"):
            referenced_basenames.add(os.path.basename(str(c["renderPath"])))

    source_bytes = source_count = 0
    proxy_bytes = proxy_count = 0
    clip_bytes = clip_count = 0
    orphan_bytes = orphan_count = 0
    proxy_paths: list[str] = []
    orphan_paths: list[str] = []

    if os.path.isdir(UPLOAD_DIR):
        for root, _dirs, files in os.walk(UPLOAD_DIR):
            for fname in files:
                fpath = os.path.join(root, fname)
                if not os.path.isfile(fpath):
                    continue
                try:
                    size = os.path.getsize(fpath)
                except OSError:
                    continue
                if fname.startswith("analysis_"):
                    proxy_bytes += size
                    proxy_count += 1
                    proxy_paths.append(fpath)
                elif fname.startswith("clip_"):
                    clip_bytes += size
                    clip_count += 1
                    if fname not in referenced_basenames:
                        orphan_bytes += size
                        orphan_count += 1
                        orphan_paths.append(fpath)
                else:
                    source_bytes += size
                    source_count += 1
                    if fname not in referenced_basenames:
                        orphan_bytes += size
                        orphan_count += 1
                        orphan_paths.append(fpath)

    database_bytes = _database_size_bytes(db)
    data_bytes = _dir_size_bytes(DATA_DIR)
    upload_bytes = source_bytes + proxy_bytes + clip_bytes
    db_video_count = db.query(func.count(VideoRecord.id)).scalar() or 0
    db_clip_count = db.query(func.count(ClipRecord.id)).scalar() or 0
    db_project_count = db.query(func.count(Project.id)).scalar() or 0
    db_post_count = db.query(func.count(PostAnalytics.id)).scalar() or 0
    ephemeral_disk = bool(os.getenv("RENDER"))

    now_ms = int(time.time() * 1000)
    expired_accounts = (
        db.query(func.count(User.id))
        .filter(
            User.deactivated_at.isnot(None),
            User.deletion_scheduled_at.isnot(None),
            User.deletion_scheduled_at <= now_ms,
        )
        .scalar()
        or 0
    )

    return {
        "uploadBytes": upload_bytes,
        "dataBytes": data_bytes,
        "databaseBytes": database_bytes,
        "totalBytes": upload_bytes + data_bytes + database_bytes,
        "databaseDialect": db.get_bind().dialect.name,
        "ephemeralDisk": ephemeral_disk,
        "dbCounts": {
            "videos": int(db_video_count),
            "clips": int(db_clip_count),
            "projects": int(db_project_count),
            "posts": int(db_post_count),
        },
        "sourceBytes": source_bytes,
        "sourceCount": source_count,
        "proxyBytes": proxy_bytes,
        "proxyCount": proxy_count,
        "clipBytes": clip_bytes,
        "clipCount": clip_count,
        "orphanBytes": orphan_bytes,
        "orphanCount": orphan_count,
        "expiredAccounts": int(expired_accounts),
        "_proxyPaths": proxy_paths,
        "_orphanPaths": orphan_paths,
    }


@router.get("/storage")
def admin_storage(
    _ctx: dict = Depends(require_admin_verified),
    db: Session = Depends(get_db),
) -> dict:
    info = _scan_storage(db)
    info.pop("_proxyPaths", None)
    info.pop("_orphanPaths", None)
    return info


class _CleanupBody(BaseModel):
    target: Literal["proxies", "orphans", "expired_accounts"]


@router.post("/storage/cleanup")
def admin_storage_cleanup(
    body: _CleanupBody,
    request: Request,
    ctx: dict = Depends(require_admin_roles("superadmin", "editor")),
    db: Session = Depends(get_db),
) -> dict:
    if body.target in ("orphans", "expired_accounts") and ctx["role"] != "superadmin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only Super admins can purge orphaned media or expired accounts.",
        )

    removed_files = 0
    freed_bytes = 0
    purged_accounts = 0

    if body.target in ("proxies", "orphans"):
        info = _scan_storage(db)
        paths = info["_proxyPaths"] if body.target == "proxies" else info["_orphanPaths"]
        for path in paths:
            try:
                size = os.path.getsize(path)
                os.remove(path)
                removed_files += 1
                freed_bytes += size
            except OSError:
                continue
    elif body.target == "expired_accounts":
        from . import auth as auth_routes
        purged_accounts = auth_routes.purge_expired_deactivated_accounts()

    record_audit(
        db,
        actor=ctx["user"],
        action=f"storage_cleanup_{body.target}",
        target_type="storage",
        target_id=body.target,
        detail=f"Removed {removed_files} files ({freed_bytes} bytes), purged {purged_accounts} expired accounts.",
        request=request,
    )
    updated = _scan_storage(db)
    updated.pop("_proxyPaths", None)
    updated.pop("_orphanPaths", None)
    return {
        "removedFiles": removed_files,
        "freedBytes": freed_bytes,
        "purgedAccounts": purged_accounts,
        "storage": updated,
    }


# --- Audit log & notification delivery (Super admin only) ------------------


@router.get("/audit")
def admin_audit(
    _ctx: dict = Depends(require_admin_roles("superadmin")),
    db: Session = Depends(get_db),
) -> dict:
    logs_rows = (
        db.query(AdminAuditLog)
        .order_by(AdminAuditLog.created_at.desc())
        .limit(120)
        .all()
    )
    logs = [
        {
            "id": row.id,
            "actorUserId": row.actor_user_id,
            "actorEmail": row.actor_email,
            "action": row.action,
            "targetType": row.target_type,
            "targetId": row.target_id,
            "detail": row.detail,
            "ip": row.ip,
            "createdAt": int(row.created_at or 0),
        }
        for row in logs_rows
    ]
    notif_counts_rows = (
        db.query(Notification.kind, func.count(Notification.id))
        .group_by(Notification.kind)
        .all()
    )
    review_emails_sent = (
        db.query(func.count(PostAnalytics.id))
        .filter(PostAnalytics.review_email_sent_at.isnot(None))
        .scalar()
        or 0
    )
    recent_reviews = (
        db.query(PostAnalytics)
        .filter(PostAnalytics.review_email_sent_at.isnot(None))
        .order_by(PostAnalytics.review_email_sent_at.desc())
        .limit(15)
        .all()
    )
    return {
        "logs": logs,
        "delivery": {
            "notificationsByKind": {str(k): int(v) for k, v in notif_counts_rows},
            "reviewEmailsSent": int(review_emails_sent),
            "recentReviewEmails": [
                {
                    "id": r.id,
                    "title": r.title,
                    "verdict": r.verdict,
                    "sentAt": int(r.review_email_sent_at or 0),
                }
                for r in recent_reviews
            ],
        },
    }
