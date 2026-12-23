"""Google Gemini generateContent provider adapter."""

from __future__ import annotations

from typing import Any

import httpx
from pydantic import SecretStr

from app.assistant.providers.base import Provider
from app.assistant.providers.capabilities import (
    AudioPart,
    Capability,
    CompletionRequest,
    CompletionResponse,
    ImagePart,
    TextPart,
    TokenUsage,
)
from app.assistant.providers.errors import ProviderInvalidRequestError


class GeminiProvider(Provider):
    """Adapter for the Gemini ``/models/{model}:generateContent`` endpoint."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: SecretStr,
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        super().__init__(base_url=base_url, timeout=timeout, transport=transport)
        self.name = "gemini"
        self._api_key = api_key

    @staticmethod
    def _part_to_gemini(part: Any) -> dict[str, Any]:
        if isinstance(part, TextPart):
            return {"text": part.text}
        if isinstance(part, ImagePart):
            if part.url:
                return {"file_data": {"mime_type": part.media_type, "file_uri": part.url}}
            return {
                "inline_data": {
                    "mime_type": part.media_type,
                    "data": part.base64,
                }
            }
        if isinstance(part, AudioPart):
            return {"inline_data": {"mime_type": part.media_type, "data": part.base64}}
        raise ProviderInvalidRequestError("gemini", "Unsupported content part.")

    async def complete(
        self,
        *,
        model: str,
        request: CompletionRequest,
        capabilities: set[Capability],
    ) -> CompletionResponse:
        self._require_capabilities(request, capabilities)
        system_parts: list[dict[str, Any]] = []
        contents: list[dict[str, Any]] = []
        for msg in request.messages:
            parts = [self._part_to_gemini(part) for part in msg.parts]
            if msg.role == "system":
                system_parts.extend(parts)
            else:
                contents.append(
                    {"role": "model" if msg.role == "assistant" else "user", "parts": parts}
                )
        if not contents:
            raise ProviderInvalidRequestError(
                "gemini", "At least one non-system message is required."
            )

        payload: dict[str, Any] = {"contents": contents}
        if system_parts:
            payload["systemInstruction"] = {"parts": system_parts}
        config: dict[str, Any] = {}
        if request.max_tokens is not None:
            config["maxOutputTokens"] = request.max_tokens
        if request.temperature is not None:
            config["temperature"] = request.temperature
        if config:
            payload["generationConfig"] = config

        body, latency_ms = await self._post_json(
            f"/models/{model}:generateContent",
            payload,
            headers={"x-goog-api-key": self._api_key.get_secret_value()},
        )
        candidates = body.get("candidates")
        if not isinstance(candidates, list) or not candidates:
            raise ProviderInvalidRequestError("gemini", "Provider returned no candidates.")
        parts = candidates[0].get("content", {}).get("parts", [])
        content = "".join(
            part.get("text", "") for part in parts if isinstance(part, dict) and "text" in part
        )
        usage_data = (
            body.get("usageMetadata") if isinstance(body.get("usageMetadata"), dict) else {}
        )
        return CompletionResponse(
            provider=self.name,
            model=model,
            content=content,
            usage=TokenUsage(
                prompt_tokens=usage_data.get("promptTokenCount"),
                completion_tokens=usage_data.get("candidatesTokenCount"),
                total_tokens=usage_data.get("totalTokenCount"),
            ),
            latency_ms=latency_ms,
        )
