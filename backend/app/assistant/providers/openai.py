"""OpenAI-compatible provider adapter (OpenAI, Groq, OpenRouter, NVIDIA, Ollama)."""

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
from app.assistant.providers.errors import ProviderCapabilityError


class OpenAICompatibleProvider(Provider):
    """Speaks the OpenAI ``/chat/completions`` protocol against any compatible base URL."""

    def __init__(
        self,
        *,
        name: str,
        base_url: str,
        api_key: SecretStr | None = None,
        timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        super().__init__(base_url=base_url, timeout=timeout, transport=transport)
        self.name = name
        self._api_key = api_key

    def _headers(self) -> dict[str, str]:
        return self._header_auth(self._api_key) if self._api_key else {}

    @staticmethod
    def _part_to_openai(part: Any) -> dict[str, Any]:
        if isinstance(part, TextPart):
            return {"type": "text", "text": part.text}
        if isinstance(part, ImagePart):
            url = part.url or f"data:{part.media_type};base64,{part.base64}"
            return {"type": "image_url", "image_url": {"url": url}}
        raise ProviderCapabilityError(
            "openai-compatible", "Audio input is not supported by this adapter."
        )

    async def complete(
        self,
        *,
        model: str,
        request: CompletionRequest,
        capabilities: set[Capability],
    ) -> CompletionResponse:
        self._require_capabilities(request, capabilities)
        if any(isinstance(part, AudioPart) for msg in request.messages for part in msg.parts):
            raise ProviderCapabilityError(self.name, "Audio input is not supported.")

        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {
                    "role": message.role,
                    "content": [self._part_to_openai(part) for part in message.parts],
                }
                for message in request.messages
            ],
        }
        if request.max_tokens is not None:
            payload["max_tokens"] = request.max_tokens
        if request.temperature is not None:
            payload["temperature"] = request.temperature

        body, latency_ms = await self._post_json(
            "/chat/completions", payload, headers=self._headers()
        )
        choices = body.get("choices")
        if not isinstance(choices, list) or not choices:
            raise ProviderCapabilityError(self.name, "Provider returned no completion choices.")
        message = choices[0].get("message", {})
        content = message.get("content", "")
        if isinstance(content, list):
            content = "".join(item.get("text", "") for item in content if isinstance(item, dict))
        if not isinstance(content, str):
            raise ProviderCapabilityError(self.name, "Provider returned non-text content.")

        usage_data = body.get("usage") if isinstance(body.get("usage"), dict) else {}
        usage = TokenUsage(
            prompt_tokens=usage_data.get("prompt_tokens"),
            completion_tokens=usage_data.get("completion_tokens"),
            total_tokens=usage_data.get("total_tokens"),
        )
        return CompletionResponse(
            provider=self.name,
            model=model,
            content=content,
            usage=usage,
            latency_ms=latency_ms,
        )
