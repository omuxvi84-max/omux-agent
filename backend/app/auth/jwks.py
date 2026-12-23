"""Supabase access-token verification via JWKS (asymmetric) or HS256 fallback."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

import jwt
from jwt import PyJWKClient

from app.auth.errors import AuthError

ASYMMETRIC_ALGORITHMS = frozenset({"RS256", "RS384", "RS512", "ES256", "ES384", "ES512", "EdDSA"})
SYMMETRIC_ALGORITHMS = frozenset({"HS256", "HS384", "HS512"})


@dataclass(frozen=True, slots=True)
class AuthenticatedUser:
    """Identity extracted from a verified Supabase access token."""

    id: uuid.UUID
    email: str | None
    role: str
    expires_at: datetime | None


class SupabaseTokenVerifier:
    """Validate Supabase JWTs without trusting unverified claims."""

    def __init__(
        self,
        *,
        jwks_url: str | None,
        jwt_secret: str | None = None,
        issuer: str | None = None,
        audience: str = "authenticated",
    ) -> None:
        self._jwks_client = (
            PyJWKClient(jwks_url, cache_keys=True, lifespan=300) if jwks_url else None
        )
        self._jwt_secret = jwt_secret
        self._issuer = issuer
        self._audience = audience

    def verify(self, token: str) -> AuthenticatedUser:
        """Verify signature, issuer, audience, expiry, role, and subject."""
        try:
            header = jwt.get_unverified_header(token)
            algorithm = header.get("alg", "")
            if algorithm in ASYMMETRIC_ALGORITHMS:
                if self._jwks_client is None:
                    raise AuthError("jwks_not_configured")
                signing_key = self._jwks_client.get_signing_key_from_jwt(token)
                key: str | object = signing_key.key
            elif algorithm in SYMMETRIC_ALGORITHMS:
                if not self._jwt_secret:
                    raise AuthError("jwt_secret_not_configured")
                key = self._jwt_secret
            else:
                raise AuthError("unsupported_algorithm")

            claims = jwt.decode(
                token,
                key,  # type: ignore[arg-type]
                algorithms=[algorithm],
                audience=self._audience,
                issuer=self._issuer,
                options={"require": ["exp", "sub", "aud", "iss"]},
            )
            if claims.get("role") != "authenticated":
                raise AuthError("invalid_role")
            subject = uuid.UUID(str(claims["sub"]))
            expires_at = datetime.fromtimestamp(claims["exp"], tz=UTC) if "exp" in claims else None
            return AuthenticatedUser(
                id=subject,
                email=claims.get("email"),
                role=str(claims["role"]),
                expires_at=expires_at,
            )
        except AuthError:
            raise
        except Exception as exc:
            # Never surface token contents or cryptographic error details.
            raise AuthError("token_verification_failed") from exc
