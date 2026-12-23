"""Per-user AI usage recording and retrieval."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.assistant.providers.capabilities import CompletionResult
from app.database.models import ModelUsage


class UsageService:
    """Records provider-reported token usage scoped to the authenticated user."""

    def __init__(self, session: Session) -> None:
        self._session = session

    def record(
        self,
        *,
        user_id: uuid.UUID,
        result: CompletionResult,
        status: str = "success",
    ) -> ModelUsage:
        usage = result.response.usage
        row = ModelUsage(
            user_id=user_id,
            provider=result.response.provider,
            model=result.response.model,
            prompt_tokens=usage.prompt_tokens,
            completion_tokens=usage.completion_tokens,
            total_tokens=usage.total_tokens,
            latency_ms=result.response.latency_ms,
            status=status,
        )
        self._session.add(row)
        self._session.commit()
        self._session.refresh(row)
        return row

    def list_for_user(self, user_id: uuid.UUID, *, limit: int = 50) -> list[ModelUsage]:
        stmt = (
            select(ModelUsage)
            .where(ModelUsage.user_id == user_id)
            .order_by(ModelUsage.created_at.desc(), ModelUsage.id.desc())
            .limit(limit)
        )
        return list(self._session.scalars(stmt).all())

    def totals_for_user(self, user_id: uuid.UUID) -> dict[str, Any]:
        stmt = select(
            func.count(ModelUsage.id).label("calls"),
            func.coalesce(func.sum(ModelUsage.prompt_tokens), 0).label("prompt_tokens"),
            func.coalesce(func.sum(ModelUsage.completion_tokens), 0).label("completion_tokens"),
            func.coalesce(func.sum(ModelUsage.total_tokens), 0).label("total_tokens"),
        ).where(ModelUsage.user_id == user_id)
        row = self._session.execute(stmt).one()
        return {
            "calls": int(row.calls),
            "prompt_tokens": int(row.prompt_tokens),
            "completion_tokens": int(row.completion_tokens),
            "total_tokens": int(row.total_tokens),
        }
