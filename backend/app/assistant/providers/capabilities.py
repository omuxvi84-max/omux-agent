"""Provider-independent chat, modality, and usage contracts."""

from __future__ import annotations

from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, Field


class Capability(StrEnum):
    """Declared capabilities of a model; never inferred from model names alone."""

    TEXT = "text"
    IMAGE_INPUT = "image_input"
    AUDIO_INPUT = "audio_input"
    STREAMING = "streaming"


class TextPart(BaseModel):
    kind: Literal["text"] = "text"
    text: str = Field(min_length=1, max_length=100_000)


class ImagePart(BaseModel):
    """Image input as either an HTTPS URL or base64-encoded bytes with media type."""

    kind: Literal["image"] = "image"
    url: str | None = None
    base64: str | None = None
    media_type: Literal["image/png", "image/jpeg", "image/webp", "image/gif"] = "image/png"

    def model_post_init(self, context: object) -> None:
        if bool(self.url) == bool(self.base64):
            raise ValueError("Provide exactly one of 'url' or 'base64'.")


class AudioPart(BaseModel):
    """Audio input as base64-encoded bytes with media type (WAV/MP3)."""

    kind: Literal["audio"] = "audio"
    base64: str = Field(min_length=1)
    media_type: Literal["audio/wav", "audio/mpeg", "audio/webm"] = "audio/wav"


ContentPart = Annotated[TextPart | ImagePart | AudioPart, Field(discriminator="kind")]


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    parts: list[ContentPart] = Field(min_length=1, max_length=100)

    def required_capabilities(self) -> set[Capability]:
        caps: set[Capability] = set()
        for part in self.parts:
            if isinstance(part, ImagePart):
                caps.add(Capability.IMAGE_INPUT)
            elif isinstance(part, AudioPart):
                caps.add(Capability.AUDIO_INPUT)
        return caps


class CompletionRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=100)
    max_tokens: int | None = Field(default=None, ge=1, le=8192)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    required_capabilities: set[Capability] = Field(default_factory=set)

    def all_capabilities(self) -> set[Capability]:
        caps = set(self.required_capabilities)
        for message in self.messages:
            caps.update(message.required_capabilities())
        return caps


class TokenUsage(BaseModel):
    """Reported provider token counts; fields are None when the provider omits them."""

    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None


class CompletionResponse(BaseModel):
    provider: str
    model: str
    content: str
    usage: TokenUsage
    latency_ms: int


class CompletionResult(BaseModel):
    """Final response plus the ordered fallback chain used to produce it."""

    response: CompletionResponse
    providers_tried: list[str]
    fallbacks_used: int
