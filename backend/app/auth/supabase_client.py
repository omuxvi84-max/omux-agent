"""Async client for Supabase Auth (GoTrue) REST endpoints."""

from __future__ import annotations

import re
from typing import Any

import httpx
from pydantic import SecretStr

from app.auth.errors import SupabaseAuthError

ERROR_CODE_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
MAPPED_STATUS = {
    400: 400,
    401: 401,
    403: 403,
    404: 404,
    422: 400,
    429: 429,
}


def _safe_error_code(payload: Any) -> str:
    if isinstance(payload, dict):
        for key in ("error_code", "error", "code"):
            value = payload.get(key)
            if isinstance(value, str) and ERROR_CODE_PATTERN.match(value):
                return value
    return "request_failed"


class SupabaseAuthClient:
    """Calls GoTrue using the public anon/publishable key; never uses service-role keys."""

    def __init__(
        self,
        *,
        base_url: str,
        anon_key: SecretStr | None,
        timeout: float = 5.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._client: httpx.AsyncClient | None = None
        if base_url:
            headers = {"Content-Type": "application/json"}
            if anon_key is not None:
                headers["apikey"] = anon_key.get_secret_value()
            self._client = httpx.AsyncClient(
                base_url=f"{base_url.rstrip('/')}/auth/v1",
                headers=headers,
                timeout=timeout,
                transport=transport,
            )

    @property
    def configured(self) -> bool:
        return self._client is not None

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()

    async def health_check(self) -> bool:
        """Check GoTrue availability without sending credentials."""
        if self._client is None:
            return False
        try:
            response = await self._client.get("/health")
            return response.status_code == 200
        except httpx.HTTPError:
            return False

    async def _request(
        self,
        method: str,
        path: str,
        *,
        payload: dict[str, Any] | None = None,
        access_token: str | None = None,
    ) -> dict[str, Any]:
        if self._client is None:
            raise SupabaseAuthError(503, "Supabase Auth is not configured")
        headers = {"Authorization": f"Bearer {access_token}"} if access_token else {}
        try:
            response = await self._client.request(method, path, json=payload, headers=headers)
        except httpx.HTTPError:
            raise SupabaseAuthError(502, "Authentication service is unavailable") from None

        if response.status_code >= 400:
            try:
                error_body = response.json()
            except ValueError:
                error_body = None
            status = MAPPED_STATUS.get(response.status_code, 502)
            raise SupabaseAuthError(status, _safe_error_code(error_body))

        return response.json() if response.content else {}

    async def signup(
        self, *, email: str, password: SecretStr, display_name: str | None = None
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "email": email,
            "password": password.get_secret_value(),
        }
        if display_name:
            payload["data"] = {"display_name": display_name}
        return await self._request("POST", "/signup", payload=payload)

    async def sign_in_with_password(self, *, email: str, password: SecretStr) -> dict[str, Any]:
        return await self._request(
            "POST",
            "/token?grant_type=password",
            payload={"email": email, "password": password.get_secret_value()},
        )

    async def refresh_session(self, *, refresh_token: str) -> dict[str, Any]:
        return await self._request(
            "POST",
            "/token?grant_type=refresh_token",
            payload={"refresh_token": refresh_token},
        )

    async def sign_out(self, *, access_token: str) -> None:
        await self._request("POST", "/logout", access_token=access_token)
