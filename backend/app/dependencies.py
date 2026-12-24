"""Shared FastAPI dependencies for Encore (session cookie + Bearer token auth)."""

from typing import Optional

from fastapi import Depends, HTTPException, Query, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .services.security import verify_access_token
from .services import sessions

bearer_scheme = HTTPBearer(auto_error=False)
SESSION_COOKIE_NAME = "encore_session"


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
