"""Dynamic provider and model registration with capability-aware routing."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from app.assistant.providers.anthropic import AnthropicProvider
from app.assistant.providers.base import Provider
from app.assistant.providers.capabilities import Capability
from app.assistant.providers.gemini import GeminiProvider
from app.assistant.providers.openai import OpenAICompatibleProvider

if TYPE_CHECKING:
    import httpx

    from app.core.config import Settings


@dataclass(frozen=True, slots=True)
class ModelSpec:
    """Registered model and its declared capabilities."""

    id: str
    provider: str
    capabilities: frozenset[Capability]
    priority: int = 0


@dataclass(frozen=True, slots=True)
class ProviderInfo:
    """Public provider metadata (never includes credentials or base URLs)."""

    name: str
    enabled: bool
    capabilities: frozenset[Capability]


class ProviderRegistry:
    """Mutable registry of configured providers and model capabilities."""

    def __init__(self) -> None:
        self._providers: dict[str, Provider] = {}
        self._model_specs: dict[str, ModelSpec] = {}

    def register_provider(self, provider: Provider) -> None:
        self._providers[provider.name] = provider

    def register_model(self, spec: ModelSpec) -> None:
        if spec.provider not in self._providers:
            raise ValueError(f"Provider '{spec.provider}' is not registered.")
        self._model_specs[spec.id] = spec

    def get_provider(self, name: str) -> Provider | None:
        return self._providers.get(name)

    def get_model(self, model_id: str) -> ModelSpec | None:
        return self._model_specs.get(model_id)

    def providers(self) -> list[ProviderInfo]:
        result: list[ProviderInfo] = []
        for name in sorted(self._providers):
            caps: set[Capability] = set()
            for spec in self._model_specs.values():
                if spec.provider == name:
                    caps.update(spec.capabilities)
            result.append(ProviderInfo(name=name, enabled=True, capabilities=frozenset(caps)))
        return result

    def models(self, *, provider: str | None = None) -> list[ModelSpec]:
        specs = [
            spec
            for spec in self._model_specs.values()
            if provider is None or spec.provider == provider
        ]
        return sorted(specs, key=lambda spec: (spec.priority, spec.provider, spec.id))

    def candidates(
        self,
        capabilities: set[Capability] | frozenset[Capability],
        *,
        preferred_model: str | None = None,
        exclude: set[str] | None = None,
    ) -> list[ModelSpec]:
        """Return an ordered fallback chain of models satisfying all capabilities."""
        required = set(capabilities) | {Capability.TEXT}
        excluded = exclude or set()
        ordered = self.models()
        if preferred_model is not None:
            preferred = self._model_specs.get(preferred_model)
            if preferred is None or not required <= preferred.capabilities:
                return []
            return [preferred] + [
                spec
                for spec in ordered
                if spec.id != preferred_model and required <= spec.capabilities
            ]
        return [
            spec for spec in ordered if spec.id not in excluded and required <= spec.capabilities
        ]

    async def aclose(self) -> None:
        for provider in self._providers.values():
            await provider.aclose()


def build_default_registry(
    settings: Settings, *, transport: httpx.AsyncBaseTransport | None = None
) -> ProviderRegistry:
    """Populate the registry with providers whose credentials are configured."""
    registry = ProviderRegistry()
    timeout = settings.ai_request_timeout

    if settings.openai_api_key:
        registry.register_provider(
            OpenAICompatibleProvider(
                name="openai",
                base_url=settings.openai_base_url,
                api_key=settings.openai_api_key,
                timeout=timeout,
                transport=transport,
            )
        )
        registry.register_model(
            ModelSpec(
                "gpt-4o-mini", "openai", frozenset({Capability.TEXT, Capability.IMAGE_INPUT}), 0
            )
        )
        registry.register_model(
            ModelSpec("gpt-4o", "openai", frozenset({Capability.TEXT, Capability.IMAGE_INPUT}), 1)
        )

    if settings.anthropic_api_key:
        registry.register_provider(
            AnthropicProvider(
                base_url=settings.anthropic_base_url,
                api_key=settings.anthropic_api_key,
                timeout=timeout,
                transport=transport,
            )
        )
        registry.register_model(
            ModelSpec("claude-3-5-haiku-latest", "anthropic", frozenset({Capability.TEXT}), 2)
        )
        registry.register_model(
            ModelSpec(
                "claude-3-5-sonnet-latest",
                "anthropic",
                frozenset({Capability.TEXT, Capability.IMAGE_INPUT}),
                3,
            )
        )

    if settings.gemini_api_key:
        registry.register_provider(
            GeminiProvider(
                base_url=settings.gemini_base_url,
                api_key=settings.gemini_api_key,
                timeout=timeout,
                transport=transport,
            )
        )
        registry.register_model(
            ModelSpec(
                "gemini-2.0-flash",
                "gemini",
                frozenset({Capability.TEXT, Capability.IMAGE_INPUT, Capability.AUDIO_INPUT}),
                4,
            )
        )

    if settings.ollama_base_url:
        registry.register_provider(
            OpenAICompatibleProvider(
                name="ollama",
                base_url=settings.ollama_base_url,
                timeout=timeout,
                transport=transport,
            )
        )
        registry.register_model(ModelSpec("llama3.2", "ollama", frozenset({Capability.TEXT}), 5))

    return registry
