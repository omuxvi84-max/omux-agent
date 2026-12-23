"""Pydantic schemas for Supabase-backed authentication and profiles."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, EmailStr, Field, SecretStr


class SignUpRequest(BaseModel):
    email: EmailStr
    password: SecretStr = Field(min_length=8, max_length=128)
    display_name: str | None = Field(default=None, max_length=100)


class TokenRequest(BaseModel):
    email: EmailStr
    password: SecretStr = Field(min_length=1, max_length=128)


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=1, max_length=2048)


class UpdateProfileRequest(BaseModel):
    display_name: str | None = Field(default=None, max_length=100)
    username: str | None = Field(
        default=None, max_length=50, pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_.-]*$"
    )


class UserSummary(BaseModel):
    id: uuid.UUID
    email: str | None = None


class AuthSessionResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str
    expires_in: int
    user: UserSummary | None = None


class SignUpResponse(BaseModel):
    status: Literal["authenticated", "confirmation_required"]
    session: AuthSessionResponse | None = None
    user: UserSummary | None = None


class UserProfileResponse(BaseModel):
    user_id: uuid.UUID
    email: str | None
    display_name: str | None
    username: str | None
    created_at: datetime
    updated_at: datetime


class AuthHealthResponse(BaseModel):
    status: Literal["healthy", "unhealthy"]
    provider: Literal["supabase_auth"] = "supabase_auth"


class MessageResponse(BaseModel):
    message: str
