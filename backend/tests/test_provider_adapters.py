"""Tests for OpenAI-compatible, Anthropic, and Gemini provider adapters."""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from app.assistant.providers.anthropic import AnthropicProvider
from app.assistant.providers.capabilities import (
    AudioPart,
    Capability,
    ChatMessage,
    CompletionRequest,
    ImagePart,
    TextPart,
)
from app.assistant.providers.errors import (
    ProviderAuthError,
    ProviderCapabilityError,
    ProviderError,
    ProviderInvalidRequestError,
    ProviderRateLimitError,
    ProviderUnavailableError,
)
from app.assistant.providers.gemini import GeminiProvider
from app.assistant.providers.openai import OpenAICompatibleProvider

TEXT_CAPS = {Capability.TEXT, Capability.IMAGE_INPUT}
ALL_CAPS = TEXT_CAPS | {Capability.AUDIO_INPUT}


def text_request(text: str = "Hello") -> CompletionRequest:
    return CompletionRequest(messages=[ChatMessage(role="user", parts=[TextPart(text=text)])])


def test_openai_compatible_adapter_sends_payload_and_parses_usage() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["path"] = request.url.path
        captured["auth"] = request.headers.get("Authorization")
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "Hi there"}}],
                "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7},
            },
        )

    provider = OpenAICompatibleProvider(
        name="openai",
        base_url="https://api.openai.com/v1",
        api_key=SecretStr("test-openai-key"),
        transport=httpx.MockTransport(handler),
    )
    result = asyncio.run(
        provider.complete(
            model="gpt-4o-mini",
            request=CompletionRequest(
                messages=[
                    ChatMessage(role="system", parts=[TextPart(text="Be concise")]),
                    ChatMessage(
                        role="user",
                        parts=[
                            TextPart(text="What is this?"),
                            ImagePart(url="https://example.com/a.png"),
                        ],
                    ),
                ],
                max_tokens=64,
                temperature=0.2,
            ),
            capabilities=TEXT_CAPS,
        )
    )
    assert captured["path"] == "/v1/chat/completions"
    assert captured["auth"] == "Bearer test-openai-key"
    assert captured["body"]["model"] == "gpt-4o-mini"
    assert captured["body"]["max_tokens"] == 64
    assert captured["body"]["messages"][1]["content"][1]["type"] == "image_url"
    assert result.content == "Hi there"
    assert result.usage.total_tokens == 7
    assert result.provider == "openai"
    assert result.latency_ms >= 0
    asyncio.run(provider.aclose())


def test_anthropic_adapter_extracts_system_and_parses_usage() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["headers"] = dict(request.headers)
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "content": [{"type": "text", "text": "Claude reply"}],
                "usage": {"input_tokens": 11, "output_tokens": 4},
            },
        )

    provider = AnthropicProvider(
        base_url="https://api.anthropic.com/v1",
        api_key=SecretStr("test-anthropic-key"),
        transport=httpx.MockTransport(handler),
    )
    result = asyncio.run(
        provider.complete(
            model="claude-3-5-sonnet-latest",
            request=CompletionRequest(
                messages=[
                    ChatMessage(role="system", parts=[TextPart(text="System rule")]),
                    ChatMessage(
                        role="user",
                        parts=[
                            TextPart(text="Describe"),
                            ImagePart(base64="AAA", media_type="image/png"),
                        ],
                    ),
                ]
            ),
            capabilities=TEXT_CAPS,
        )
    )
    assert captured["headers"]["x-api-key"] == "test-anthropic-key"
    assert captured["headers"]["anthropic-version"] == "2023-06-01"
    assert captured["body"]["system"] == "System rule"
    assert captured["body"]["messages"][0]["content"][1]["source"]["data"] == "AAA"
    assert result.content == "Claude reply"
    assert result.usage.total_tokens == 15
    asyncio.run(provider.aclose())


def test_gemini_adapter_uses_header_auth_and_supports_audio() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["path"] = request.url.path
        captured["query"] = request.url.query.decode()
        captured["key_header"] = request.headers.get("x-goog-api-key")
        captured["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "candidates": [{"content": {"parts": [{"text": "Gemini reply"}]}}],
                "usageMetadata": {
                    "promptTokenCount": 8,
                    "candidatesTokenCount": 3,
                    "totalTokenCount": 11,
                },
            },
        )

    provider = GeminiProvider(
        base_url="https://generativelanguage.googleapis.com/v1beta",
        api_key=SecretStr("test-gemini-key"),
        transport=httpx.MockTransport(handler),
    )
    result = asyncio.run(
        provider.complete(
            model="gemini-2.0-flash",
            request=CompletionRequest(
                messages=[
                    ChatMessage(
                        role="user",
                        parts=[AudioPart(base64="UklGRg==", media_type="audio/wav")],
                    )
                ]
            ),
            capabilities=ALL_CAPS,
        )
    )
    assert captured["path"] == "/v1beta/models/gemini-2.0-flash:generateContent"
    assert captured["query"] == ""
    assert captured["key_header"] == "test-gemini-key"
    assert captured["body"]["contents"][0]["parts"][0]["inline_data"]["data"] == "UklGRg=="
    assert result.content == "Gemini reply"
    assert result.usage.total_tokens == 11
    asyncio.run(provider.aclose())


@pytest.mark.parametrize(
    ("status", "body", "expected"),
    [
        (401, {"error": {"code": "invalid_api_key"}}, ProviderAuthError),
        (429, {"error": {"code": "rate_limit_exceeded"}}, ProviderRateLimitError),
        (400, {"error": {"code": "invalid_request"}}, ProviderInvalidRequestError),
        (500, {"error": {"message": "internal"}}, ProviderUnavailableError),
    ],
)
def test_upstream_errors_are_normalized_and_sanitized(
    status: int, body: dict[str, Any], expected: type[ProviderError]
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=body)

    provider = OpenAICompatibleProvider(
        name="openai",
        base_url="https://api.openai.com/v1",
        api_key=SecretStr("test-key"),
        transport=httpx.MockTransport(handler),
    )
    with pytest.raises(expected) as exc_info:
        asyncio.run(
            provider.complete(model="gpt-4o-mini", request=text_request(), capabilities=TEXT_CAPS)
        )
    assert "test-key" not in exc_info.value.message
    assert "internal" not in exc_info.value.message
    asyncio.run(provider.aclose())


def test_capability_mismatch_and_network_failure() -> None:
    provider = OpenAICompatibleProvider(
        name="openai",
        base_url="https://api.openai.com/v1",
        api_key=SecretStr("test-key"),
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json={})),
    )
    audio_request = CompletionRequest(
        messages=[
            ChatMessage(role="user", parts=[AudioPart(base64="UklGRg==", media_type="audio/wav")])
        ]
    )
    with pytest.raises(ProviderCapabilityError):
        asyncio.run(
            provider.complete(model="gpt-4o-mini", request=audio_request, capabilities=TEXT_CAPS)
        )
    asyncio.run(provider.aclose())

    unreachable = OpenAICompatibleProvider(
        name="openai",
        base_url="https://api.openai.com/v1",
        api_key=SecretStr("test-key"),
        transport=httpx.MockTransport(
            lambda request: (_ for _ in ()).throw(httpx.ConnectError("offline"))
        ),
    )
    with pytest.raises(ProviderUnavailableError):
        asyncio.run(
            unreachable.complete(
                model="gpt-4o-mini", request=text_request(), capabilities=TEXT_CAPS
            )
        )
    asyncio.run(unreachable.aclose())
