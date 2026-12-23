"""Tests for application factory, lifecycle, and error handling."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.assistant.providers.registry import ProviderRegistry
from app.assistant.providers.router import ModelRouter
from app.auth.jwks import SupabaseTokenVerifier
from app.auth.supabase_client import SupabaseAuthClient
from app.core.redis import RedisClient
from app.database.session import Database
from app.main import create_app
from tests.conftest import make_settings


def test_application_factory_wires_settings_and_routes() -> None:
    settings = make_settings(app_name="omux-test", api_version="v1")
    app = create_app(settings)

    assert isinstance(app, FastAPI)
    assert app.title == "omux-test"
    assert app.version == "v1"
    assert app.state.settings is settings
    assert app.state.started_at is None
    paths = set(app.openapi()["paths"])
    assert {"/", "/api/v1/health", "/api/v1/health/ready"} <= paths


def test_lifecycle_initializes_and_releases_infrastructure() -> None:
    app = create_app(make_settings())
    assert app.state.started_at is None

    with TestClient(app):
        assert isinstance(app.state.database, Database)
        assert isinstance(app.state.redis, RedisClient)
        assert isinstance(app.state.supabase_auth, SupabaseAuthClient)
        assert isinstance(app.state.token_verifier, SupabaseTokenVerifier)
        assert isinstance(app.state.provider_registry, ProviderRegistry)
        assert isinstance(app.state.model_router, ModelRouter)
        assert app.state.started_at is not None
        started_at = app.state.started_at
        released: list[str] = []

        async def close_auth() -> None:
            released.append("supabase_auth")

        async def close_registry() -> None:
            released.append("provider_registry")

        app.state.database.dispose = lambda: released.append("database")
        app.state.redis.close = lambda: released.append("redis")
        app.state.supabase_auth.aclose = close_auth
        app.state.provider_registry.aclose = close_registry

    assert app.state.started_at == started_at
    assert released == ["provider_registry", "supabase_auth", "redis", "database"]


def test_not_found_returns_consistent_error_envelope(client: TestClient) -> None:
    response = client.get("/api/v1/unknown")
    assert response.status_code == 404
    assert response.json() == {
        "error": {"code": "not_found", "message": "Not Found"},
        "path": "/api/v1/unknown",
    }


def test_method_not_allowed_returns_consistent_error_envelope(client: TestClient) -> None:
    response = client.post("/api/v1/health")
    assert response.status_code == 405
    body = response.json()
    assert body["error"]["code"] == "method_not_allowed"
    assert body["path"] == "/api/v1/health"


def test_validation_error_does_not_echo_submitted_values() -> None:
    app = create_app(make_settings())

    @app.get("/probe")
    def probe(limit: int) -> dict[str, int]:
        return {"limit": limit}

    with TestClient(app) as test_client:
        response = test_client.get("/probe", params={"limit": "super-secret-value"})

    assert response.status_code == 422
    body = response.json()
    assert body["error"]["code"] == "validation_error"
    assert "super-secret-value" not in response.text


def test_unhandled_error_returns_generic_message() -> None:
    app = create_app(make_settings())

    @app.get("/boom")
    def boom() -> None:
        raise RuntimeError("internal-credential-leak")

    with TestClient(app, raise_server_exceptions=False) as test_client:
        response = test_client.get("/boom")

    assert response.status_code == 500
    body = response.json()
    assert body["error"]["code"] == "internal_error"
    assert body["error"]["message"] == "Internal server error."
    assert "internal-credential-leak" not in response.text
