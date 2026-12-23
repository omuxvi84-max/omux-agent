"""User profile and audit operations scoped to authenticated users."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.orm import Session

from app.database.models import AuditLog, Profile


class UserService:
    """Data access for Supabase-managed profile and audit tables."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def get_profile(self, user_id: uuid.UUID) -> Profile | None:
        return self._session.get(Profile, user_id)

    def update_profile(
        self,
        user_id: uuid.UUID,
        *,
        display_name: str | None = None,
        username: str | None = None,
    ) -> Profile | None:
        profile = self.get_profile(user_id)
        if profile is None:
            return None
        if display_name is not None:
            profile.display_name = display_name or None
        if username is not None:
            profile.username = username or None
        self._session.add(profile)
        self._session.commit()
        self._session.refresh(profile)
        return profile

    def record_audit(
        self,
        *,
        actor_user_id: uuid.UUID | None,
        action: str,
        resource_type: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        """Append a sanitized audit entry; callers must never pass credentials."""
        self._session.add(
            AuditLog(
                actor_user_id=actor_user_id,
                action=action,
                resource_type=resource_type,
                details=details or {},
            )
        )
        self._session.commit()
