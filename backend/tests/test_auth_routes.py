"""End-to-end tests for authentication and profile endpoints."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime

import httpx
import jwt
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select

from app.auth.jwks import SupabaseTokenVerifier
from app.auth.supabase_client import SupabaseAuthClient
from app.database.models import AuditLog, Profile
from app.main import create_app
from tests.conftest import make_settings, make_sqlite_database

SUPABASE_URL = "https://cfqztbkcjmvrainaxgrn.supabase.co"
ISSUER = f"{SUPABASE_URL}/auth/v1"
AUDIENCE = "authenticated"
JWT_SECRET = "test-only-hs256-secret-not-real-32b+"


def make_token(user_id: uuid.UUID, *, email: str = "alice@example.com", **overrides: object) -> str:
    now = int(datetime.now(UTC).timestamp())
    claims: dict[str, object] = {
        "sub": str(user_id),
        "aud": AUDIENCE,
        "iss": ISSUER,
        "role": "authenticated",
        "email": email,
        "iat": now,
        "exp": now + 3600,
    }
    claims.update(overrides)
    return jwt.encode(claims, JWT_SECRET, algorithm="HS256")


@contextmanager
def auth_client(handler: object) -> Iterator[tuple[TestClient, FastAPI]]:
    app = create_app(make_settings(supabase_url=SUPABASE_URL, supabase_anon_key="public-test-anon"))
    with TestClient(app) as client:
        app.state.database = make_sqlite_database()
        app.state.token_verifier = SupabaseTokenVerifier(
            jwks_url=None,
            jwt_secret=JWT_SECRET,
            issuer=ISSUER,
            audience=AUDIENCE,
        )
        app.state.supabase_auth = SupabaseAuthClient(
            base_url=SUPABASE_URL,
            anon_key=SecretStr("public-test-anon"),
            transport=httpx.MockTransport(handler),  # type: ignore[arg-type]
        )
        yield client, app


def seed_profile(app: FastAPI, user_id: uuid.UUID, *, display_name: str) -> None:
    with app.state.database.session() as session:
        session.add(Profile(user_id=user_id, display_name=display_name))
        session.commit()


def audit_actions(app: FastAPI) -> list[str]:
    with app.state.database.session() as session:
        return [row.action for row in session.scalars(select(AuditLog)).all()]


def test_auth_health_reports_go_true_state() -> None:
    with auth_client(lambda request: httpx.Response(200, json={"version": "v2"})) as (client, _):
        response = client.get("/api/v1/auth/health")
        assert response.status_code == 200
        assert response.json() == {"status": "healthy", "provider": "supabase_auth"}

    with auth_client(lambda request: httpx.Response(500)) as (client, _):
        response = client.get("/api/v1/auth/health")
        assert response.status_code == 503
        assert response.json()["status"] == "unhealthy"


def test_signup_returns_session_and_records_audit() -> None:
    user_id = uuid.uuid4()
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "access_token": "access-token-value",
                "refresh_token": "refresh-token-value",
                "token_type": "bearer",
                "expires_in": 3600,
                "user": {"id": str(user_id), "email": "alice@example.com"},
            },
        )

    with auth_client(handler) as (client, app):
        response = client.post(
            "/api/v1/auth/signup",
            json={
                "email": "alice@example.com",
                "password": "strong-password",
                "display_name": "Alice",
            },
        )
        assert response.status_code == 201
        body = response.json()
        assert body["status"] == "authenticated"
        assert body["session"]["access_token"] == "access-token-value"
        assert body["user"]["id"] == str(user_id)
        assert "strong-password" not in response.text
        assert seen["body"]["data"] == {"display_name": "Alice"}
        assert audit_actions(app) == ["auth.sign_up"]


def test_signup_with_email_confirmation_returns_status() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"user": {"id": str(uuid.uuid4()), "email": "bob@example.com"}}
        )

    with auth_client(handler) as (client, _):
        response = client.post(
            "/api/v1/auth/signup",
            json={"email": "bob@example.com", "password": "strong-password"},
        )
        assert response.status_code == 201
        assert response.json()["status"] == "confirmation_required"
        assert response.json()["session"] is None


def test_token_and_refresh_endpoints() -> None:
    user_id = uuid.uuid4()
    session_json = {
        "access_token": "access-value",
        "refresh_token": "refresh-value",
        "token_type": "bearer",
        "expires_in": 3600,
        "user": {"id": str(user_id), "email": "alice@example.com"},
    }
    with auth_client(lambda request: httpx.Response(200, json=session_json)) as (client, app):
        token_response = client.post(
            "/api/v1/auth/token",
            json={"email": "alice@example.com", "password": "strong-password"},
        )
        assert token_response.status_code == 200
        assert token_response.json()["access_token"] == "access-value"
        assert "strong-password" not in token_response.text

        refresh_response = client.post(
            "/api/v1/auth/refresh", json={"refresh_token": "refresh-value"}
        )
        assert refresh_response.status_code == 200
        assert refresh_response.json()["refresh_token"] == "refresh-value"
        assert "refresh-value" not in audit_actions(app)


def test_me_requires_valid_authenticated_token() -> None:
    user_id = uuid.uuid4()
    with auth_client(lambda request: httpx.Response(200)) as (client, _):
        no_header = client.get("/api/v1/auth/me")
        assert no_header.status_code == 401
        assert no_header.headers["WWW-Authenticate"] == "Bearer"

        service_role = make_token(user_id, role="service_role")
        assert (
            client.get(
                "/api/v1/auth/me", headers={"Authorization": f"Bearer {service_role}"}
            ).status_code
            == 401
        )

        expired = make_token(user_id, exp=int(datetime.now(UTC).timestamp()) - 10)
        assert (
            client.get(
                "/api/v1/auth/me", headers={"Authorization": f"Bearer {expired}"}
            ).status_code
            == 401
        )


def test_me_returns_own_profile_with_email() -> None:
    user_id = uuid.uuid4()
    with auth_client(lambda request: httpx.Response(200)) as (client, app):
        seed_profile(app, user_id, display_name="Alice")
        token = make_token(user_id, email="alice@example.com")
        response = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 200
        body = response.json()
        assert body["user_id"] == str(user_id)
        assert body["email"] == "alice@example.com"
        assert body["display_name"] == "Alice"


def test_patch_me_updates_only_authenticated_user() -> None:
    alice_id, bob_id = uuid.uuid4(), uuid.uuid4()
    with auth_client(lambda request: httpx.Response(200)) as (client, app):
        seed_profile(app, alice_id, display_name="Alice")
        seed_profile(app, bob_id, display_name="Bob")
        token = make_token(alice_id)
        response = client.patch(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {token}"},
            json={"display_name": "Alice Updated", "username": "alice"},
        )
        assert response.status_code == 200
        assert response.json()["display_name"] == "Alice Updated"
        assert response.json()["username"] == "alice"

        with app.state.database.session() as session:
            bob = session.get(Profile, bob_id)
            assert bob is not None
            assert bob.display_name == "Bob"
            assert bob.username is None
        assert audit_actions(app) == ["auth.profile_updated"]


def test_signout_revokes_supabase_session() -> None:
    user_id = uuid.uuid4()
    seen: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("Authorization"))
        return httpx.Response(204)

    with auth_client(handler) as (client, app):
        token = make_token(user_id)
        response = client.post("/api/v1/auth/signout", headers={"Authorization": f"Bearer {token}"})
        assert response.status_code == 200
        assert response.json() == {"message": "Signed out."}
        assert seen == [f"Bearer {token}"]
        assert audit_actions(app) == ["auth.sign_out"]


def test_upstream_error_and_validation_error_hide_sensitive_values() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={"error": "invalid_grant", "error_description": "secret-user@example.com"},
        )

    with auth_client(handler) as (client, _):
        failure = client.post(
            "/api/v1/auth/token",
            json={"email": "secret-user@example.com", "password": "wrong-password"},
        )
        assert failure.status_code == 400
        assert failure.json()["error"]["code"] == "supabase_auth_error"
        assert "invalid_grant" in failure.text
        assert "wrong-password" not in failure.text
        assert "secret-user@example.com" not in failure.text

        invalid = client.post(
            "/api/v1/auth/signup",
            json={"email": "alice@example.com", "password": "short"},
        )
        assert invalid.status_code == 422
        assert "short" not in invalid.text
