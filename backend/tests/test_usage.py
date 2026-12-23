"""Tests for per-user AI usage recording and isolation."""

from __future__ import annotations

import uuid

from app.assistant.providers.capabilities import (
    CompletionResponse,
    CompletionResult,
    TokenUsage,
)
from app.assistant.usage import UsageService
from tests.conftest import make_sqlite_database


def _result(model: str = "gpt-4o-mini") -> CompletionResult:
    return CompletionResult(
        response=CompletionResponse(
            provider="openai",
            model=model,
            content="ok",
            usage=TokenUsage(prompt_tokens=10, completion_tokens=5, total_tokens=15),
            latency_ms=42,
        ),
        providers_tried=["openai"],
        fallbacks_used=0,
    )


def test_usage_is_recorded_and_isolated_per_user() -> None:
    database = make_sqlite_database()
    alice_id, bob_id = uuid.uuid4(), uuid.uuid4()
    try:
        with database.session() as session:
            service = UsageService(session)
            service.record(user_id=alice_id, result=_result())
            service.record(user_id=alice_id, result=_result("gpt-4o"))

        with database.session() as session:
            service = UsageService(session)
            assert service.totals_for_user(alice_id) == {
                "calls": 2,
                "prompt_tokens": 20,
                "completion_tokens": 10,
                "total_tokens": 30,
            }
            assert service.totals_for_user(bob_id) == {
                "calls": 0,
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
            }
            assert {row.model for row in service.list_for_user(alice_id)} == {
                "gpt-4o-mini",
                "gpt-4o",
            }
            assert len(service.list_for_user(alice_id, limit=1)) == 1
            assert service.list_for_user(bob_id) == []
    finally:
        database.dispose()


def test_usage_handles_missing_provider_token_counts() -> None:
    database = make_sqlite_database()
    user_id = uuid.uuid4()
    result = CompletionResult(
        response=CompletionResponse(
            provider="ollama",
            model="llama3.2",
            content="ok",
            usage=TokenUsage(),
            latency_ms=15,
        ),
        providers_tried=["ollama"],
        fallbacks_used=0,
    )
    try:
        with database.session() as session:
            row = UsageService(session).record(user_id=user_id, result=result)
            assert row.prompt_tokens is None
            assert row.total_tokens is None
            assert UsageService(session).totals_for_user(user_id)["calls"] == 1
    finally:
        database.dispose()
