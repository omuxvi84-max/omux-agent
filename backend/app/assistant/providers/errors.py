"""Normalized provider errors safe for logging and API responses."""

from __future__ import annotations


class ProviderError(Exception):
    """Base error for AI provider operations; message must not contain secrets."""

    code = "provider_error"
    retryable = False

    def __init__(self, provider: str, message: str) -> None:
        super().__init__(message)
        self.provider = provider
        self.message = message


class ProviderAuthError(ProviderError):
    code = "provider_auth_error"


class ProviderRateLimitError(ProviderError):
    code = "provider_rate_limit"
    retryable = True


class ProviderUnavailableError(ProviderError):
    code = "provider_unavailable"
    retryable = True


class ProviderInvalidRequestError(ProviderError):
    code = "provider_invalid_request"


class ProviderCapabilityError(ProviderError):
    code = "provider_capability_error"


class NoAvailableModelError(ProviderError):
    code = "no_available_model"

    def __init__(
        self, message: str = "No configured model supports the requested capabilities."
    ) -> None:
        super().__init__("registry", message)


class AllProvidersFailedError(ProviderError):
    """Raised after every model in the fallback chain has failed."""

    def __init__(self, attempts: list[ProviderError]) -> None:
        super().__init__("router", "All configured providers failed.")
        self.attempts = attempts
