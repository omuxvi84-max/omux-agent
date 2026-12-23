"""Anthropic Claude Messages API provider adapter."""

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

ANTHROPIC_VERSION = "2023-06-01"


class AnthropicProvider(Provider):
    """Adapter for Anthropic's ``/messages`` endpoint."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: SecretStr,
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        super().__init__(base_url=base_url, timeout=timeout, transport=transport)
        self.name = "anthropic"
        self._api_key = api_key

    def _headers(self) -> dict[str, str]:
        return {
            "x-api-key": self._api_key.get_secret_value(),
            "anthropic-version": ANTHROPIC_VERSION,
        }

    @staticmethod
    def _part_to_anthropic(part: Any) -> dict[str, Any]:
        if isinstance(part, TextPart):
            return {"type": "text", "text": part.text}
        if isinstance(part, ImagePart):
            if part.base64 is None:
                raise ProviderInvalidRequestError(
                    "anthropic", "Anthropic image input requires base64-encoded data."
                )
            return {
                "type": "image",
                "source": {"type": "base64", "media_type": part.media_type, "data": part.base64},
            }
        raise ProviderInvalidRequestError("anthropic", "Audio input is not supported.")

    async def complete(
        self,
        *,
        model: str,
        request: CompletionRequest,
        capabilities: set[Capability],
    ) -> CompletionResponse:
        self._require_capabilities(request, capabilities)
        if any(isinstance(part, AudioPart) for msg in request.messages for part in msg.parts):
            raise ProviderInvalidRequestError("anthropic", "Audio input is not supported.")

        system_text = "\n".join(
            part.text
            for msg in request.messages
            if msg.role == "system"
            for part in msg.parts
            if isinstance(part, TextPart)
        )
        payload: dict[str, Any] = {
            "model": model,
            "max_tokens": request.max_tokens or 1024,
            "messages": [
                {
                    "role": msg.role,
                    "content": [self._part_to_anthropic(part) for part in msg.parts],
                }
                for msg in request.messages
                if msg.role != "system"
            ],
        }
        if system_text:
            payload["system"] = system_text
        if request.temperature is not None:
            payload["temperature"] = request.temperature

        body, latency_ms = await self._post_json("/messages", payload, headers=self._headers())
        blocks = body.get("content")
        if not isinstance(blocks, list):
            raise ProviderInvalidRequestError("anthropic", "Provider returned no content blocks.")
        content = "".join(
            block.get("text", "")
            for block in blocks
            if isinstance(block, dict) and block.get("type") == "text"
        )
        usage_data = body.get("usage") if isinstance(body.get("usage"), dict) else {}
        prompt_tokens = usage_data.get("input_tokens")
        completion_tokens = usage_data.get("output_tokens")
        total_tokens = (
            prompt_tokens + completion_tokens
            if isinstance(prompt_tokens, int) and isinstance(completion_tokens, int)
            else None
        )
        return CompletionResponse(
            provider=self.name,
            model=model,
            content=content,
            usage=TokenUsage(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=total_tokens,
            ),
            latency_ms=latency_ms,
        )
