"""End-to-end tests for Phase 5 agent runtime endpoints."""

from __future__ import annotations

import json
import uuid
from typing import Any

import httpx
from fastapi.testclient import TestClient

from app.auth.jwks import SupabaseTokenVerifier
from app.main import create_app
from tests.conftest import make_settings, make_sqlite_database
from tests.test_auth_routes import ISSUER, JWT_SECRET, SUPABASE_URL, make_token


def agent_client(handler: Any):
    settings = make_settings(
        supabase_url=SUPABASE_URL,
        supabase_anon_key="public-test-anon",
        openai_api_key="test-provider-key",
    )
    app = create_app(settings)
    client = TestClient(app)
    app.state.database = make_sqlite_database()
    app.state.token_verifier = SupabaseTokenVerifier(
        jwks_url=None, jwt_secret=JWT_SECRET, issuer=ISSUER, audience="authenticated"
    )
    app.state.provider_registry = None
    return client, app, handler


def _install_router(app, handler):
    from app.assistant.providers.registry import build_default_registry
    from app.assistant.providers.router import ModelRouter

    settings = make_settings(openai_api_key="test-provider-key")
    registry = build_default_registry(settings, transport=httpx.MockTransport(handler))
    app.state.provider_registry = registry
    app.state.model_router = ModelRouter(registry)
    return registry


def test_agent_endpoints_require_authentication() -> None:
    _, app, handler = agent_client(lambda request: httpx.Response(200))
    _install_router(app, handler)
    client = TestClient(app)
    assert client.get("/api/v1/agent/capabilities").status_code == 401
    assert client.get("/api/v1/agent/conversations").status_code == 401
    assert client.post("/api/v1/agent/run", json={"message": "Hi"}).status_code == 401


def test_capabilities_and_full_conversation_flow() -> None:
    bodies: list[dict[str, Any]] = []
    user_id = uuid.uuid4()
    headers = {"Authorization": f"Bearer {make_token(user_id)}"}

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        bodies.append(body)
        reply = (
            '{"response": "Hello, I can help with conversation and planning.", '
            '"steps": [{"capability": "plan", "instruction": "understand request"}]}'
            if len(bodies) == 1
            else (
                '{"needs_clarification": true, '
                '"clarification_question": "Which task?", "steps": []}'
            )
        )
        return httpx.Response(200, json={"choices": [{"message": {"content": reply}}]})

    _, app, _ = agent_client(handler)
    _install_router(app, handler)
    client = TestClient(app)

    caps = client.get("/api/v1/agent/capabilities", headers=headers)
    assert caps.status_code == 200
    assert {item["name"] for item in caps.json()["capabilities"]} == {
        "converse",
        "plan",
        "clarify",
    }
    assert any("External tools" in limitation for limitation in caps.json()["limitations"])

    created = client.post("/api/v1/agent/conversations", json={}, headers=headers)
    assert created.status_code == 201
    conversation_id = created.json()["id"]
    listed = client.get("/api/v1/agent/conversations", headers=headers)
    assert len(listed.json()) == 1

    first = client.post(
        "/api/v1/agent/run",
        headers=headers,
        json={"message": "What can you do?", "conversation_id": conversation_id},
    )
    assert first.status_code == 200
    first_body = first.json()
    assert first_body["status"] == "completed"
    assert first_body["content"] == "Hello, I can help with conversation and planning."
    assert first_body["steps"][0]["status"] == "completed"
    assert first_body["provider"] == "openai"
    assert first_body["model"] == "gpt-4o-mini"

    task = client.get(f"/api/v1/agent/tasks/{first_body['task_id']}", headers=headers)
    assert task.status_code == 200 and task.json()["status"] == "completed"

    second = client.post(
        "/api/v1/agent/run",
        headers=headers,
        json={"message": "Do something", "conversation_id": conversation_id},
    )
    assert second.status_code == 200
    assert second.json()["status"] == "needs_clarification"
    assert second.json()["clarification_question"] == "Which task?"
    assert [m["role"] for m in bodies[1]["messages"]] == [
        "system",
        "user",
        "assistant",
        "user",
    ]

    messages = client.get(
        f"/api/v1/agent/conversations/{conversation_id}/messages", headers=headers
    )
    assert messages.status_code == 200
    assert [m["role"] for m in messages.json()] == ["user", "assistant", "user", "assistant"]
    assert (
        "test-provider-key" not in client.get("/api/v1/agent/conversations", headers=headers).text
    )


def test_agent_isolates_users_and_returns_honest_502_on_provider_failure() -> None:
    alice = uuid.uuid4()
    bob = uuid.uuid4()
    alice_headers = {"Authorization": f"Bearer {make_token(alice)}"}
    bob_headers = {"Authorization": f"Bearer {make_token(bob)}"}

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "bad key"}})

    _, app, _ = agent_client(handler)
    _install_router(app, handler)
    client = TestClient(app)

    created = client.post("/api/v1/agent/conversations", json={}, headers=alice_headers)
    conversation_id = created.json()["id"]
    assert (
        client.get(
            f"/api/v1/agent/conversations/{conversation_id}/messages", headers=bob_headers
        ).status_code
        == 404
    )
    assert client.get("/api/v1/agent/tasks/not-a-uuid", headers=alice_headers).status_code == 400

    failed = client.post(
        "/api/v1/agent/run",
        headers=alice_headers,
        json={"message": "Hello", "conversation_id": conversation_id},
    )
    assert failed.status_code == 502
    assert failed.json()["error"]["code"] == "provider_failure"
    assert "bad key" not in failed.text
