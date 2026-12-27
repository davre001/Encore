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


def resolve_admin_role(user: User, db: Session) -> tuple[bool, str]:
    """Enforce the double lock for admin privileges.

    - Main admins are verified by ADMIN_EMAILS allowlist and always get "superadmin".
    - Delegated admins must have role == "admin", be active (not suspended/deactivated),
      and hold an accepted AdminInvite record for their email address.
    """
    email = (user.email or "").strip().lower()
    if email in ADMIN_EMAILS:
        return True, "superadmin"
    if bool(getattr(user, "suspended", False)) or user.deactivated_at is not None:
        return False, "user"
    if (getattr(user, "role", "user") or "user") == "admin":
        accepted = (
            db.query(AdminInvite)
            .filter(
                AdminInvite.email == email,
                AdminInvite.status == "accepted",
            )
            .first()
        )
        if accepted is not None:
            return True, "admin"
    return False, "user"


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
    """Require an authenticated admin (main superadmin or accepted delegated admin)."""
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
        "is_main_admin": role == "superadmin",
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


def require_main_admin_verified(
    ctx: dict = Depends(require_admin_verified),
) -> dict:
    """Require the verified main admin (superadmin) for admin team management."""
    if not ctx.get("is_main_admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the main admin can manage admin access.",
        )
    return ctx
