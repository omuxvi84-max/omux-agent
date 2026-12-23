"""Provider-independent AI model registry, adapters, and router."""

from app.assistant.providers.capabilities import (
    AudioPart,
    Capability,
    ChatMessage,
    CompletionRequest,
    CompletionResponse,
    CompletionResult,
    ImagePart,
    TextPart,
    TokenUsage,
)
from app.assistant.providers.registry import ModelSpec, ProviderInfo, ProviderRegistry
from app.assistant.providers.router import ModelRouter

__all__ = [
    "AudioPart",
    "Capability",
    "ChatMessage",
    "CompletionRequest",
    "CompletionResponse",
    "CompletionResult",
    "ImagePart",
    "ModelRouter",
    "ModelSpec",
    "ProviderInfo",
    "ProviderRegistry",
    "TextPart",
    "TokenUsage",
]
