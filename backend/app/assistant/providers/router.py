"""Model selection, routing, and fallback execution."""

from __future__ import annotations

import logging

from app.assistant.providers.capabilities import CompletionRequest, CompletionResult
from app.assistant.providers.errors import (
    AllProvidersFailedError,
    NoAvailableModelError,
    ProviderError,
)
from app.assistant.providers.registry import ProviderRegistry

logger = logging.getLogger(__name__)


class ModelRouter:
    """Selects models by capability and executes a bounded fallback chain."""

    def __init__(self, registry: ProviderRegistry, *, fallback_enabled: bool = True) -> None:
        self._registry = registry
        self._fallback_enabled = fallback_enabled

    async def complete(
        self,
        request: CompletionRequest,
        *,
        preferred_model: str | None = None,
    ) -> CompletionResult:
        chain = self._registry.candidates(
            request.all_capabilities(), preferred_model=preferred_model
        )
        if not chain:
            raise NoAvailableModelError()
        if not self._fallback_enabled and preferred_model is not None:
            chain = chain[:1]

        attempts: list[ProviderError] = []
        tried_providers: list[str] = []
        failed_providers: set[str] = set()
        for spec in chain:
            if spec.provider in failed_providers:
                continue
            provider = self._registry.get_provider(spec.provider)
            if provider is None:
                continue
            tried_providers.append(spec.provider)
            try:
                response = await provider.complete(
                    model=spec.id, request=request, capabilities=set(spec.capabilities)
                )
            except ProviderError as exc:
                attempts.append(exc)
                logger.warning(
                    "ai_provider_failed",
                    extra={
                        "provider": spec.provider,
                        "model": spec.id,
                        "code": exc.code,
                        "retryable": exc.retryable,
                    },
                )
                if exc.code in {"provider_rate_limit", "provider_auth_error"}:
                    failed_providers.add(spec.provider)
                if not self._fallback_enabled or not exc.retryable:
                    break
                continue

            logger.info(
                "ai_completion",
                extra={
                    "provider": response.provider,
                    "model": response.model,
                    "prompt_tokens": response.usage.prompt_tokens,
                    "completion_tokens": response.usage.completion_tokens,
                    "total_tokens": response.usage.total_tokens,
                    "latency_ms": response.latency_ms,
                    "fallbacks_used": len(attempts),
                },
            )
            return CompletionResult(
                response=response,
                providers_tried=tried_providers,
                fallbacks_used=len(attempts),
            )

        if attempts:
            raise AllProvidersFailedError(attempts)
        raise NoAvailableModelError()
