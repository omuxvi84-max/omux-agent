"""Authentication and user profile endpoints backed by Supabase Auth."""

from __future__ import annotations

import logging
import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy.orm import Session

from app.auth.dependencies import bearer_scheme, get_current_user
from app.auth.jwks import AuthenticatedUser
from app.auth.schemas import (
    AuthHealthResponse,
    AuthSessionResponse,
    MessageResponse,
    RefreshRequest,
    SignUpRequest,
    SignUpResponse,
    TokenRequest,
    UpdateProfileRequest,
    UserProfileResponse,
    UserSummary,
)
from app.auth.service import UserService
from app.database.session import get_session

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/auth", tags=["auth"])


def _user_summary(data: Any) -> UserSummary | None:
    if isinstance(data, dict) and data.get("id"):
        return UserSummary.model_validate(data)
    return None


def _session_response(data: dict[str, Any]) -> AuthSessionResponse | None:
    if data.get("access_token"):
        return AuthSessionResponse.model_validate(data)
    return None


def _record_audit(
    request: Request,
    *,
    actor_user_id: uuid.UUID | None,
    action: str,
    resource_type: str = "user",
) -> None:
    try:
        with request.app.state.database.session() as session:
            UserService(session).record_audit(
                actor_user_id=actor_user_id,
                action=action,
                resource_type=resource_type,
            )
    except Exception:
        logger.warning("audit_write_failed", extra={"action": action})


def _profile_response(profile: Any, email: str | None) -> UserProfileResponse:
    return UserProfileResponse(
        user_id=profile.user_id,
        email=email,
        display_name=profile.display_name,
        username=profile.username,
        created_at=profile.created_at,
        updated_at=profile.updated_at,
    )


@router.get("/health", response_model=AuthHealthResponse)
async def get_auth_health(request: Request, response: Response) -> AuthHealthResponse:
    """Check Supabase Auth (GoTrue) availability without credentials."""
    healthy = await request.app.state.supabase_auth.health_check()
    response.status_code = status.HTTP_200_OK if healthy else status.HTTP_503_SERVICE_UNAVAILABLE
    return AuthHealthResponse(status="healthy" if healthy else "unhealthy")


@router.post("/signup", response_model=SignUpResponse, status_code=status.HTTP_201_CREATED)
async def signup(payload: SignUpRequest, request: Request) -> SignUpResponse:
    """Register a user through Supabase Auth; profile creation is handled by DB triggers."""
    data = await request.app.state.supabase_auth.signup(
        email=str(payload.email),
        password=payload.password,
        display_name=payload.display_name,
    )
    user = _user_summary(data.get("user"))
    session = _session_response(data)
    _record_audit(request, actor_user_id=user.id if user else None, action="auth.sign_up")
    if session is not None:
        return SignUpResponse(status="authenticated", session=session, user=user)
    return SignUpResponse(status="confirmation_required", user=user)


@router.post("/token", response_model=AuthSessionResponse)
async def sign_in(payload: TokenRequest, request: Request) -> AuthSessionResponse:
    """Exchange email and password for Supabase access and refresh tokens."""
    data = await request.app.state.supabase_auth.sign_in_with_password(
        email=str(payload.email), password=payload.password
    )
    session = _session_response(data)
    if session is None:
        raise HTTPException(status_code=502, detail="Authentication service returned no session.")
    _record_audit(
        request, actor_user_id=session.user.id if session.user else None, action="auth.sign_in"
    )
    return session


@router.post("/refresh", response_model=AuthSessionResponse)
async def refresh(payload: RefreshRequest, request: Request) -> AuthSessionResponse:
    """Rotate a Supabase refresh token for a new access token."""
    data = await request.app.state.supabase_auth.refresh_session(
        refresh_token=payload.refresh_token
    )
    session = _session_response(data)
    if session is None:
        raise HTTPException(status_code=502, detail="Authentication service returned no session.")
    return session


@router.post("/signout", response_model=MessageResponse)
async def signout(
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
) -> MessageResponse:
    """Revoke the current Supabase session; access tokens expire naturally."""
    if credentials is None:
        raise HTTPException(status_code=401, detail="Authentication required.")
    await request.app.state.supabase_auth.sign_out(access_token=credentials.credentials)
    _record_audit(request, actor_user_id=current_user.id, action="auth.sign_out")
    return MessageResponse(message="Signed out.")


@router.get("/me", response_model=UserProfileResponse)
def get_me(
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
) -> UserProfileResponse:
    """Return the authenticated user's profile from ``public.profiles``."""
    profile = UserService(session).get_profile(current_user.id)
    if profile is None:
        raise HTTPException(status_code=404, detail="User profile not found.")
    return _profile_response(profile, current_user.email)


@router.patch("/me", response_model=UserProfileResponse)
def update_me(
    payload: UpdateProfileRequest,
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
) -> UserProfileResponse:
    """Update only the authenticated user's own profile fields."""
    updates = payload.model_dump(exclude_unset=True)
    profile = UserService(session).update_profile(current_user.id, **updates)
    if profile is None:
        raise HTTPException(status_code=404, detail="User profile not found.")
    _record_audit(request, actor_user_id=current_user.id, action="auth.profile_updated")
    return _profile_response(profile, current_user.email)
