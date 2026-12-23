"""Shared fixtures for the backend test suite."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app

CONFIG_ENV_KEYS = (
    "APP_NAME",
    "ENVIRONMENT",
    "DEBUG",
    "API_HOST",
    "API_PORT",
    "API_VERSION",
    "API_ROOT_PATH",
    "LOG_LEVEL",
    "DATABASE_URL",
    "POSTGRES_HOST",
    "POSTGRES_PORT",
    "POSTGRES_DB",
    "POSTGRES_USER",
    "POSTGRES_PASSWORD",
    "REDIS_URL",
    "CELERY_BROKER_URL",
    "CELERY_RESULT_BACKEND",
)


def make_settings(**overrides: object) -> Settings:
    """Create Settings without reading .env or ambient configuration."""
    return Settings(_env_file=None, **overrides)


def set_dependency_health(app: FastAPI, *, postgres: bool = True, redis: bool = True) -> None:
    """Override live dependency checks for deterministic readiness tests."""
    app.state.database.check_health = lambda: postgres
    app.state.redis.check_health = lambda: redis


@pytest.fixture(autouse=True)
def isolated_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep tests independent of developer environment variables."""
    for key in CONFIG_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)


@pytest.fixture
def settings() -> Settings:
    return make_settings()


@pytest.fixture
def app(settings: Settings) -> FastAPI:
    return create_app(settings)


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    """Client that executes the full application startup/shutdown lifecycle."""
    with TestClient(app) as test_client:
        yield test_client
