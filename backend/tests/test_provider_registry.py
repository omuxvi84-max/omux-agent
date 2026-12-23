"""Tests for provider registry, capability routing, and fallback execution."""

from __future__ import annotations

import asyncio

import httpx
import pytest

from app.assistant.providers.capabilities import (
    Capability,
    ChatMessage,
    CompletionRequest,
    TextPart,
)
from app.assistant.providers.errors import (
    AllProvidersFailedError,
    NoAvailableModelError,
    ProviderAuthError,
)
from app.assistant.providers.openai import OpenAICompatibleProvider
from app.assistant.providers.registry import ModelSpec, ProviderRegistry, build_default_registry
from app.assistant.providers.router import ModelRouter
from tests.conftest import make_settings

TEXT_CAPS = frozenset({Capability.TEXT})
IMAGE_CAPS = frozenset({Capability.TEXT, Capability.IMAGE_INPUT})
AUDIO_CAPS = frozenset({Capability.TEXT, Capability.AUDIO_INPUT})


def _request(text: str = "Hello") -> CompletionRequest:
    return CompletionRequest(messages=[ChatMessage(role="user", parts=[TextPart(text=text)])])


def test_default_registry_registers_only_configured_providers() -> None:
    empty = build_default_registry(make_settings())
    assert empty.providers() == []
    assert empty.models() == []

    configured = build_default_registry(
        make_settings(
            openai_api_key="test-openai-key",
            gemini_api_key="test-gemini-key",
            ollama_base_url="http://localhost:11434/v1",
        )
    )
    assert [p.name for p in configured.providers()] == ["gemini", "ollama", "openai"]
    assert [m.id for m in configured.models()] == [
        "gpt-4o-mini",
        "gpt-4o",
        "gemini-2.0-flash",
        "llama3.2",
    ]
    gemini_model = configured.get_model("gemini-2.0-flash")
    assert gemini_model is not None
    assert Capability.AUDIO_INPUT in gemini_model.capabilities
    assert "OPENAI_BASE_URL" not in repr(configured.models())
    assert "test-openai-key" not in repr(configured.providers())
    asyncio.run(configured.aclose())


def test_dynamic_model_registration_and_capability_filtering() -> None:
    registry = ProviderRegistry()
    provider = OpenAICompatibleProvider(
        name="openai",
        base_url="https://api.openai.com/v1",
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json={})),
    )
    registry.register_provider(provider)
    with pytest.raises(ValueError, match="not registered"):
        registry.register_model(ModelSpec("m1", "unknown", TEXT_CAPS))

    registry.register_model(ModelSpec("text-only", "openai", TEXT_CAPS, priority=0))
    registry.register_model(ModelSpec("vision", "openai", IMAGE_CAPS, priority=1))
    registry.register_model(ModelSpec("audio", "openai", AUDIO_CAPS, priority=2))

    assert [m.id for m in registry.candidates(TEXT_CAPS)] == [
        "text-only",
        "vision",
        "audio",
    ]
    assert [m.id for m in registry.candidates(IMAGE_CAPS)] == ["vision"]
    assert [m.id for m in registry.candidates(AUDIO_CAPS)] == ["audio"]
    assert [m.id for m in registry.candidates(TEXT_CAPS, preferred_model="vision")] == [
        "vision",
        "text-only",
        "audio",
    ]
    assert registry.candidates(TEXT_CAPS, preferred_model="missing") == []
    assert registry.candidates(AUDIO_CAPS, preferred_model="text-only") == []
    asyncio.run(registry.aclose())


def test_router_falls_back_on_retryable_error() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = request.content.decode()
        calls.append(body)
        if "primary" in body:
            return httpx.Response(429, json={"error": {"code": "rate_limit"}})
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": "fallback answer"}}],
                "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
            },
        )

    registry = ProviderRegistry()
    transport = httpx.MockTransport(handler)
    registry.register_provider(
        OpenAICompatibleProvider(
            name="openai", base_url="https://api.openai.com/v1", transport=transport
        )
    )
    registry.register_provider(
        OpenAICompatibleProvider(
            name="fallback", base_url="https://fallback.example.com/v1", transport=transport
        )
    )
    registry.register_model(ModelSpec("primary", "openai", TEXT_CAPS, priority=0))
    registry.register_model(ModelSpec("secondary", "fallback", TEXT_CAPS, priority=1))

    result = asyncio.run(ModelRouter(registry).complete(_request()))
    assert result.response.content == "fallback answer"
    assert result.response.model == "secondary"
    assert result.fallbacks_used == 1
    assert result.providers_tried == ["openai", "fallback"]
    assert len(calls) == 2
    asyncio.run(registry.aclose())


def test_router_stops_on_non_retryable_error() -> None:
    calls: list[bytes] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.content)
        return httpx.Response(401, json={"error": {"code": "invalid_api_key"}})

    registry = ProviderRegistry()
    registry.register_provider(
        OpenAICompatibleProvider(
            name="openai",
            base_url="https://api.openai.com/v1",
            transport=httpx.MockTransport(handler),
        )
    )
    registry.register_model(ModelSpec("primary", "openai", TEXT_CAPS, priority=0))
    registry.register_model(ModelSpec("secondary", "openai", TEXT_CAPS, priority=1))

    with pytest.raises(AllProvidersFailedError) as exc_info:
        asyncio.run(ModelRouter(registry).complete(_request()))
    assert isinstance(exc_info.value.attempts[0], ProviderAuthError)
    assert len(calls) == 1
    asyncio.run(registry.aclose())


def test_router_raises_when_no_model_available() -> None:
    registry = ProviderRegistry()
    with pytest.raises(NoAvailableModelError):
        asyncio.run(ModelRouter(registry).complete(_request()))
