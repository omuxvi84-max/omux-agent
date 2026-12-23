"""Tests for Supabase JWT verification."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from app.auth.errors import AuthError
from app.auth.jwks import SupabaseTokenVerifier

TEST_SECRET = "test-only-hs256-secret-not-a-real-key-32b+"
ISSUER = "https://cfqztbkcjmvrainaxgrn.supabase.co/auth/v1"
AUDIENCE = "authenticated"


def verifier(**overrides: object) -> SupabaseTokenVerifier:
    defaults = {
        "jwks_url": None,
        "jwt_secret": TEST_SECRET,
        "issuer": ISSUER,
        "audience": AUDIENCE,
    }
    defaults.update(overrides)
    return SupabaseTokenVerifier(**defaults)  # type: ignore[arg-type]


def make_token(**overrides: object) -> str:
    now = int(datetime.now(UTC).timestamp())
    claims: dict[str, object] = {
        "sub": str(uuid.uuid4()),
        "aud": AUDIENCE,
        "iss": ISSUER,
        "role": "authenticated",
        "email": "alice@example.com",
        "iat": now,
        "exp": now + 3600,
    }
    claims.update(overrides)
    return jwt.encode(claims, TEST_SECRET, algorithm="HS256")


def test_valid_token_returns_authenticated_user() -> None:
    user_id = uuid.uuid4()
    token = make_token(sub=str(user_id))
    user = verifier().verify(token)
    assert user.id == user_id
    assert user.email == "alice@example.com"
    assert user.role == "authenticated"
    assert user.expires_at is not None


@pytest.mark.parametrize(
    "claims",
    [
        {"exp": int(datetime.now(UTC).timestamp()) - 10},
        {"aud": "service_role"},
        {"iss": "https://evil.example.com/auth/v1"},
        {"role": "service_role"},
        {"role": "anon"},
        {"sub": "not-a-uuid"},
        {"sub": None},
    ],
)
def test_invalid_claims_are_rejected(claims: dict[str, object]) -> None:
    with pytest.raises(AuthError):
        verifier().verify(make_token(**claims))


def test_tampered_signature_is_rejected() -> None:
    token = make_token()
    tampered = token[:-4] + ("AAAA" if not token.endswith("AAAA") else "BBBB")
    with pytest.raises(AuthError):
        verifier().verify(tampered)


def test_unsupported_algorithm_is_rejected() -> None:
    with pytest.raises(AuthError, match="unsupported_algorithm"):
        verifier().verify(
            jwt.encode(
                {
                    "sub": str(uuid.uuid4()),
                    "aud": AUDIENCE,
                    "iss": ISSUER,
                    "role": "authenticated",
                    "exp": int(datetime.now(UTC).timestamp()) + 3600,
                },
                key="",
                algorithm="none",
            )
        )


def test_missing_verification_material_is_rejected() -> None:
    with pytest.raises(AuthError, match="jwt_secret_not_configured"):
        verifier(jwt_secret=None).verify(make_token())

    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    asymmetric_token = jwt.encode(
        {
            "sub": str(uuid.uuid4()),
            "aud": AUDIENCE,
            "iss": ISSUER,
            "role": "authenticated",
            "exp": int(datetime.now(UTC).timestamp()) + 3600,
        },
        private_key,
        algorithm="RS256",
    )
    with pytest.raises(AuthError, match="jwks_not_configured"):
        verifier().verify(asymmetric_token)
