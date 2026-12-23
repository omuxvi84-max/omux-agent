"""Tests for Redis client lifecycle and health checks."""

from __future__ import annotations

import pytest
from redis.exceptions import RedisError

from app.core.redis import RedisClient


def test_redis_health_check_succeeds(monkeypatch: pytest.MonkeyPatch) -> None:
    client = RedisClient("redis://localhost:6379/0")
    monkeypatch.setattr(client.client, "ping", lambda: True)
    assert client.check_health() is True
    client.close()


def test_redis_health_check_returns_false_on_connection_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = RedisClient("redis://localhost:6379/0")

    def fail_ping() -> bool:
        raise RedisError("connection refused")

    monkeypatch.setattr(client.client, "ping", fail_ping)
    assert client.check_health() is False
    client.close()
