"""Base provider abstraction with normalized HTTP and error handling."""

from __future__ import annotations

import re
import time
from abc import ABC, abstractmethod
from typing import Any

import httpx
from pydantic import SecretStr

from app.assistant.providers.capabilities import Capability, CompletionRequest, CompletionResponse
from app.assistant.providers.errors import (
    ProviderAuthError,
    ProviderCapabilityError,
    ProviderInvalidRequestError,
    ProviderRateLimitError,
    ProviderUnavailableError,
)

ERROR_CODE_PATTERN = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")
STATUS_TO_ERROR = {
    400: ProviderInvalidRequestError,
    401: ProviderAuthError,
    403: ProviderAuthError,
    404: ProviderInvalidRequestError,
    422: ProviderInvalidRequestError,
    429: ProviderRateLimitError,
}


def _safe_upstream_code(payload: Any) -> str:
    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            for key in ("code", "type", "status"):
                value = error.get(key)
                if isinstance(value, (str, int)) and ERROR_CODE_PATTERN.match(str(value)):
                    return str(value)
        elif isinstance(error, str) and ERROR_CODE_PATTERN.match(error):
            return error
    return "request_failed"


class Provider(ABC):
    """Uniform interface implemented by every AI model provider adapter."""

    name: str

    def __init__(
        self,
        *,
        base_url: str,
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._client = httpx.AsyncClient(
            base_url=base_url.rstrip("/"),
            timeout=timeout,
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _post_json(
        self,
        path: str,
        payload: dict[str, Any],
        *,
        headers: dict[str, str] | None = None,
        params: dict[str, str] | None = None,
    ) -> tuple[dict[str, Any], int]:
        """POST JSON and return (body, latency_ms), raising normalized errors."""
        started = time.perf_counter()
        try:
            response = await self._client.post(path, json=payload, headers=headers, params=params)
        except httpx.TimeoutException:
            raise ProviderUnavailableError(self.name, "Provider request timed out.") from None
        except httpx.HTTPError:
            raise ProviderUnavailableError(self.name, "Provider is unreachable.") from None
        latency_ms = int((time.perf_counter() - started) * 1000)

        if response.status_code >= 400:
            try:
                code = _safe_upstream_code(response.json())
            except ValueError:
                code = "request_failed"
            error_cls = STATUS_TO_ERROR.get(response.status_code, ProviderUnavailableError)
            raise error_cls(self.name, f"{self.name}: {code} (HTTP {response.status_code})")

        try:
            body = response.json()
        except ValueError:
            raise ProviderUnavailableError(self.name, "Provider returned invalid JSON.") from None
        if not isinstance(body, dict):
            raise ProviderUnavailableError(self.name, "Provider returned an unexpected payload.")
        return body, latency_ms

    def _require_capabilities(
        self, request: CompletionRequest, capabilities: set[Capability]
    ) -> None:
        missing = request.all_capabilities() - capabilities
        if missing:
            names = ", ".join(sorted(missing))
            raise ProviderCapabilityError(
                self.name, f"Model does not support requested capabilities: {names}."
            )

    @staticmethod
    def _header_auth(api_key: SecretStr) -> dict[str, str]:
        return {"Authorization": f"Bearer {api_key.get_secret_value()}"}

    @abstractmethod
    async def complete(
        self,
        *,
        model: str,
        request: CompletionRequest,
        capabilities: set[Capability],
    ) -> CompletionResponse:
        """Execute a single completion request against this provider."""
