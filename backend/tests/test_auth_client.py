"""Tests for the Supabase Auth (GoTrue) HTTP client."""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest
from pydantic import SecretStr

from app.auth.errors import SupabaseAuthError
from app.auth.supabase_client import SupabaseAuthClient

BASE_URL = "https://cfqztbkcjmvrainaxgrn.supabase.co"
ANON_KEY = "public-test-anon-key"


def make_client(handler: object, *, configured: bool = True) -> SupabaseAuthClient:
    return SupabaseAuthClient(
        base_url=BASE_URL if configured else "",
        anon_key=SecretStr(ANON_KEY),
        transport=httpx.MockTransport(handler),  # type: ignore[arg-type]
    )


def test_health_check_reports_go_true_status() -> None:
    healthy = make_client(lambda request: httpx.Response(200, json={"version": "v2.200.0"}))
    unhealthy = make_client(lambda request: httpx.Response(500, text="error"))
    assert asyncio.run(healthy.health_check()) is True
    assert asyncio.run(unhealthy.health_check()) is False
    asyncio.run(healthy.aclose())
    asyncio.run(unhealthy.aclose())


def test_signup_sends_expected_payload_and_returns_session() -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["path"] = request.url.path
        captured["apikey"] = request.headers.get("apikey")
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={"access_token": "access-123", "refresh_token": "refresh-123", "expires_in": 3600},
        )

    client = make_client(handler)
    result = asyncio.run(
        client.signup(
            email="alice@example.com",
            password=SecretStr("strong-password"),
            display_name="Alice",
        )
    )
    assert captured["method"] == "POST"
    assert captured["path"] == "/auth/v1/signup"
    assert captured["apikey"] == ANON_KEY
    assert captured["body"] == {
        "email": "alice@example.com",
        "password": "strong-password",
        "data": {"display_name": "Alice"},
    }
    assert result["access_token"] == "access-123"
    asyncio.run(client.aclose())


def test_password_sign_in_and_refresh_target_correct_grants() -> None:
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path + "?" + request.url.query.decode())
        return httpx.Response(200, json={"access_token": "a", "refresh_token": "r"})

    client = make_client(handler)
    asyncio.run(client.sign_in_with_password(email="a@b.com", password=SecretStr("pw")))
    asyncio.run(client.refresh_session(refresh_token="refresh-123"))
    assert paths == [
        "/auth/v1/token?grant_type=password",
        "/auth/v1/token?grant_type=refresh_token",
    ]
    asyncio.run(client.aclose())


def test_sign_out_sends_bearer_token() -> None:
    seen: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("Authorization"))
        return httpx.Response(204)

    client = make_client(handler)
    asyncio.run(client.sign_out(access_token="access-token"))
    assert seen == ["Bearer access-token"]
    asyncio.run(client.aclose())


def test_error_messages_are_sanitized() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "error": "invalid_grant",
                "error_description": "secret-user@example.com invalid credentials",
            },
        )

    client = make_client(handler)
    with pytest.raises(SupabaseAuthError) as exc_info:
        asyncio.run(client.sign_in_with_password(email="a@b.com", password=SecretStr("pw")))
    assert exc_info.value.status_code == 400
    assert exc_info.value.message == "invalid_grant"
    assert "secret-user@example.com" not in exc_info.value.message
    asyncio.run(client.aclose())


def test_transport_failure_maps_to_502() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline")

    client = make_client(handler)
    with pytest.raises(SupabaseAuthError) as exc_info:
        asyncio.run(client.sign_in_with_password(email="a@b.com", password=SecretStr("pw")))
    assert exc_info.value.status_code == 502
    assert "offline" not in exc_info.value.message
    asyncio.run(client.aclose())


def test_unconfigured_client_reports_503() -> None:
    client = make_client(lambda request: httpx.Response(200), configured=False)
    assert client.configured is False
    assert asyncio.run(client.health_check()) is False
    with pytest.raises(SupabaseAuthError) as exc_info:
        asyncio.run(client.sign_out(access_token="token"))
    assert exc_info.value.status_code == 503
