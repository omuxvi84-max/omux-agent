"""End-to-end tests for AI provider, catalog, completion, and usage endpoints."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.assistant.providers.registry import build_default_registry
from app.assistant.providers.router import ModelRouter
from app.auth.jwks import SupabaseTokenVerifier
from app.main import create_app
from tests.conftest import make_settings, make_sqlite_database
from tests.test_auth_routes import ISSUER, JWT_SECRET, SUPABASE_URL, make_token

AUTH_HEADER = {"Authorization": f"Bearer {make_token(uuid.uuid4())}"}


@contextmanager
def ai_client(
    handler: Any, *, openai: bool = True, anthropic: bool = False
) -> Iterator[tuple[TestClient, FastAPI]]:
    provider_settings = make_settings(
        openai_api_key="test-provider-key" if openai else None,
        anthropic_api_key="test-anthropic-key" if anthropic else None,
    )
    app = create_app(
        make_settings(
            supabase_url=SUPABASE_URL,
            supabase_anon_key="public-test-anon",
            openai_api_key=provider_settings.openai_api_key,
            anthropic_api_key=provider_settings.anthropic_api_key,
        )
    )
    with TestClient(app) as client:
        app.state.database = make_sqlite_database()
        app.state.token_verifier = SupabaseTokenVerifier(
            jwks_url=None, jwt_secret=JWT_SECRET, issuer=ISSUER, audience="authenticated"
        )
        registry = build_default_registry(provider_settings, transport=httpx.MockTransport(handler))
        app.state.provider_registry = registry
        app.state.model_router = ModelRouter(registry)
        yield client, app


def test_catalog_exposes_capabilities_without_secrets() -> None:
    with ai_client(lambda request: httpx.Response(200)) as (client, _):
        providers = client.get("/api/v1/ai/providers")
        assert providers.status_code == 200
        assert [p["name"] for p in providers.json()] == ["openai"]

        models = client.get("/api/v1/ai/models")
        assert models.status_code == 200
        assert [m["id"] for m in models.json()] == ["gpt-4o-mini", "gpt-4o"]
        assert "image_input" in models.json()[0]["capabilities"]
        assert "test-provider-key" not in providers.text + models.text
        assert "api.openai.com" not in providers.text + models.text


def test_resolve_requires_authentication_and_filters_capabilities() -> None:
    with ai_client(lambda request: httpx.Response(200)) as (client, _):
        assert client.post("/api/v1/ai/resolve", json={}).status_code == 401

        response = client.post(
            "/api/v1/ai/resolve",
            headers=AUTH_HEADER,
            json={"required_capabilities": ["image_input"]},
        )
        assert response.status_code == 200
        assert [m["id"] for m in response.json()["chain"]] == ["gpt-4o-mini", "gpt-4o"]


def test_complete_executes_and_records_usage() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["auth"] = request.headers.get("Authorization")
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "Hello from provider"}}],
                "usage": {"prompt_tokens": 4, "completion_tokens": 3, "total_tokens": 7},
            },
        )

    user_id = uuid.uuid4()
    with ai_client(handler) as (client, _):
        response = client.post(
            "/api/v1/ai/complete",
            headers={"Authorization": f"Bearer {make_token(user_id)}"},
            json={"messages": [{"role": "user", "parts": [{"kind": "text", "text": "Hi"}]}]},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["provider"] == "openai"
        assert body["model"] == "gpt-4o-mini"
        assert body["content"] == "Hello from provider"
        assert body["usage"]["total_tokens"] == 7
        assert body["fallbacks_used"] == 0
        assert captured["auth"] == "Bearer test-provider-key"
        assert "test-provider-key" not in response.text

        usage = client.get(
            "/api/v1/ai/usage", headers={"Authorization": f"Bearer {make_token(user_id)}"}
        )
        assert usage.status_code == 200
        assert usage.json()["calls"] == 1
        assert usage.json()["total_tokens"] == 7
        assert usage.json()["records"][0]["model"] == "gpt-4o-mini"


def test_complete_falls_back_across_providers() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        provider = "openai" if "openai.com" in str(request.url.host) else "anthropic"
        calls.append(provider)
        if provider == "openai":
            return httpx.Response(429, json={"error": {"code": "rate_limit"}})
        return httpx.Response(
            200,
            json={
                "content": [{"type": "text", "text": "Anthropic fallback"}],
                "usage": {"input_tokens": 2, "output_tokens": 3},
            },
        )

    with ai_client(handler, openai=True, anthropic=True) as (client, _):
        response = client.post(
            "/api/v1/ai/complete",
            headers=AUTH_HEADER,
            json={"messages": [{"role": "user", "parts": [{"kind": "text", "text": "Hi"}]}]},
        )
        assert response.status_code == 200
        body = response.json()
        assert body["provider"] == "anthropic"
        assert body["fallbacks_used"] == 1
        assert body["providers_tried"] == ["openai", "anthropic"]
        assert body["usage"]["total_tokens"] == 5
        assert calls == ["openai", "anthropic"]


def test_complete_rejects_unsupported_capabilities_and_unknown_models() -> None:
    with ai_client(lambda request: httpx.Response(200)) as (client, _):
        audio = client.post(
            "/api/v1/ai/complete",
            headers=AUTH_HEADER,
            json={
                "messages": [
                    {
                        "role": "user",
                        "parts": [
                            {"kind": "audio", "base64": "UklGRg==", "media_type": "audio/wav"}
                        ],
                    }
                ]
            },
        )
        assert audio.status_code == 400
        assert audio.json()["error"]["code"] == "no_available_model"

        unknown = client.post(
            "/api/v1/ai/complete",
            headers=AUTH_HEADER,
            json={
                "model": "unknown-model",
                "messages": [{"role": "user", "parts": [{"kind": "text", "text": "Hi"}]}],
            },
        )
        assert unknown.status_code == 400
        assert unknown.json()["error"]["code"] == "no_available_model"


def test_usage_is_isolated_between_users() -> None:
    alice_id, bob_id = uuid.uuid4(), uuid.uuid4()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "ok"}}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            },
        )

    with ai_client(handler) as (client, _):
        response = client.post(
            "/api/v1/ai/complete",
            headers={"Authorization": f"Bearer {make_token(alice_id)}"},
            json={"messages": [{"role": "user", "parts": [{"kind": "text", "text": "Hi"}]}]},
        )
        assert response.status_code == 200
        alice_usage = client.get(
            "/api/v1/ai/usage", headers={"Authorization": f"Bearer {make_token(alice_id)}"}
        ).json()
        bob_usage = client.get(
            "/api/v1/ai/usage", headers={"Authorization": f"Bearer {make_token(bob_id)}"}
        ).json()
        assert alice_usage["calls"] == 1
        assert bob_usage["calls"] == 0
        assert bob_usage["records"] == []
