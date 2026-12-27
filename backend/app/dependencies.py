"""Shared FastAPI dependencies for Encore (session cookie + Bearer token auth + Admin RBAC)."""

from typing import Optional

from fastapi import Depends, HTTPException, Query, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from .config import ADMIN_EMAILS
from .db import get_db
from .models.user import AdminInvite, User
from .services.security import verify_access_token, verify_admin_stepup_token
from .services import sessions

bearer_scheme = HTTPBearer(auto_error=False)
SESSION_COOKIE_NAME = "encore_session"
ADMIN_COOKIE_NAME = "encore_admin_stepup"

VALID_ADMIN_ROLES = {"superadmin", "editor", "viewer"}

ROLE_LABELS = {
    "superadmin": "Super admin",
    "editor": "Editor",
    "viewer": "Viewer",
}

ROLE_PERMISSIONS = {
    "superadmin": {
        "tabs": ["overview", "team", "users", "jobs", "ai", "storage", "audit"],
        "canManageAdmins": True,
        "canManageUsers": True,
        "canClearJobs": True,
        "canEditDna": True,
        "canDeleteLessons": True,
        "canCleanupProxies": True,
        "canCleanupDestructive": True,
    },
    "editor": {
        "tabs": ["overview", "users", "jobs", "ai", "storage"],
        "canManageAdmins": False,
        "canManageUsers": False,
        "canClearJobs": True,
        "canEditDna": True,
        "canDeleteLessons": True,
        "canCleanupProxies": True,
        "canCleanupDestructive": False,
    },
    "viewer": {
        "tabs": ["overview", "jobs", "ai", "storage"],
        "canManageAdmins": False,
        "canManageUsers": False,
        "canClearJobs": False,
        "canEditDna": False,
        "canDeleteLessons": False,
        "canCleanupProxies": False,
        "canCleanupDestructive": False,
    },
}


def is_main_admin_email(email: Optional[str]) -> bool:
    return (email or "").strip().lower() in ADMIN_EMAILS


def normalize_admin_role(raw: Optional[str]) -> str:
    val = (raw or "").strip().lower()
    if val == "admin":
        return "editor"
    if val in VALID_ADMIN_ROLES:
        return val
    return "editor"


def resolve_admin_role(user: User, db: Session) -> tuple[bool, str]:
    """Enforce the double lock for admin privileges.

    - Main admins are verified by ADMIN_EMAILS allowlist and always get "superadmin".
    - Delegated admins must have role in {superadmin, editor, viewer, admin}, be active
      (not suspended/deactivated), and hold an accepted AdminInvite record for their email.
    """
    email = (user.email or "").strip().lower()
    if is_main_admin_email(email):
        return True, "superadmin"
    if bool(getattr(user, "suspended", False)) or user.deactivated_at is not None:
        return False, "user"
    raw_role = (getattr(user, "role", "user") or "user").strip().lower()
    if raw_role in VALID_ADMIN_ROLES or raw_role == "admin":
        accepted = (
            db.query(AdminInvite)
            .filter(
                AdminInvite.email == email,
                AdminInvite.status == "accepted",
            )
            .first()
        )
        if accepted is not None:
            return True, normalize_admin_role(raw_role)
    return False, "user"


def permissions_for_role(role: str) -> dict:
    return dict(ROLE_PERMISSIONS.get(role, ROLE_PERMISSIONS["viewer"]))


def get_auth_claims(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    access_token: Optional[str] = Query(default=None),
) -> dict:
    """Verify the session cookie or bearer token and enforce inactivity expiration."""
    token = access_token
    if credentials and credentials.scheme.lower() == "bearer":
        token = credentials.credentials
    if not token:
        token = request.cookies.get(SESSION_COOKIE_NAME)

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    claims = verify_access_token(token)
    if claims is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user_id = str(claims["sub"])
    sid = claims.get("sid")
    iat = int(claims.get("iat") or 0)
    ok, reason = sessions.validate_session(user_id, sid, iat)
    if not ok:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=reason,
            headers={"WWW-Authenticate": "Bearer"},
        )
    if sid:
        sessions.touch_session(str(sid))

    return claims


def get_user_id(claims: dict = Depends(get_auth_claims)) -> str:
    """Return the authenticated Encore user id."""
    return str(claims["sub"])


def get_optional_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> Optional[User]:
    """Return the signed-in User if a valid session is present, else None."""
    token = None
    if credentials and credentials.scheme.lower() == "bearer":
        token = credentials.credentials
    if not token:
        token = request.cookies.get(SESSION_COOKIE_NAME)
    if not token:
        return None
    claims = verify_access_token(token)
    if not claims:
        return None
    user_id = str(claims["sub"])
    sid = claims.get("sid")
    iat = int(claims.get("iat") or 0)
    ok, _ = sessions.validate_session(user_id, sid, iat)
    if not ok:
        return None
    return db.query(User).filter(User.id == user_id).first()


def extract_admin_stepup_claims(request: Request, user_id: str, session_id: Optional[str]) -> Optional[dict]:
    """Extract and validate an admin step-up token bound to this user and session."""
    token = request.headers.get("x-admin-token") or request.cookies.get(ADMIN_COOKIE_NAME)
    if not token:
        return None
    step_claims = verify_admin_stepup_token(token.strip())
    if not step_claims:
        return None
    if str(step_claims.get("sub") or "") != user_id:
        return None
    token_sid = step_claims.get("sid")
    if session_id and token_sid and str(token_sid) != str(session_id):
        return None
    return step_claims


def require_admin_user(
    claims: dict = Depends(get_auth_claims),
    db: Session = Depends(get_db),
) -> dict:
    """Require an authenticated admin (superadmin, editor, or viewer)."""
    user_id = str(claims["sub"])
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required.",
        )
    if bool(getattr(user, "suspended", False)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This account has been suspended.",
        )
    is_admin, role = resolve_admin_role(user, db)
    if not is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required.",
        )
    return {
        "user": user,
        "claims": claims,
        "role": role,
        "is_main_admin": is_main_admin_email(user.email),
        "permissions": permissions_for_role(role),
    }


def require_admin_verified(
    request: Request,
    ctx: dict = Depends(require_admin_user),
) -> dict:
    """Require an admin who has completed Passkey or Email OTP step-up verification."""
    user: User = ctx["user"]
    sid = ctx["claims"].get("sid")
    step_claims = extract_admin_stepup_claims(request, user.id, str(sid) if sid else None)
    if not step_claims:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin verification required.",
            headers={"X-Admin-StepUp-Required": "1"},
        )
    return {**ctx, "stepup": step_claims}


def require_admin_roles(*allowed_roles: str):
    """Dependency factory restricting an admin endpoint to specific verified roles."""
    allowed = {r.strip().lower() for r in allowed_roles}

    def _checker(ctx: dict = Depends(require_admin_verified)) -> dict:
        role = str(ctx.get("role") or "").lower()
        if role not in allowed:
            labels = ", ".join(ROLE_LABELS.get(r, r) for r in allowed_roles)
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"This action requires {labels} permission.",
            )
        return ctx

    return _checker


def require_main_admin_verified(
    ctx: dict = Depends(require_admin_verified),
) -> dict:
    """Require the verified main admin for irreversible root actions."""
    if not ctx.get("is_main_admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the main admin can perform this action.",
        )
    return ctx
