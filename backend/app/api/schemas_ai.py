"""Pydantic response and request schemas for AI provider infrastructure."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.assistant.providers.capabilities import Capability, ChatMessage, TokenUsage


class CompletionApiRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=100)
    model: str | None = Field(default=None, max_length=128)
    max_tokens: int | None = Field(default=None, ge=1, le=8192)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    required_capabilities: set[Capability] = Field(default_factory=set)


class CompletionApiResponse(BaseModel):
    provider: str
    model: str
    content: str
    usage: TokenUsage
    latency_ms: int
    providers_tried: list[str]
    fallbacks_used: int


class ModelInfoResponse(BaseModel):
    id: str
    provider: str
    capabilities: list[Capability]
    priority: int


class ProviderInfoResponse(BaseModel):
    name: str
    enabled: bool
    capabilities: list[Capability]


class ResolveRequest(BaseModel):
    required_capabilities: set[Capability] = Field(default_factory=set)
    preferred_model: str | None = Field(default=None, max_length=128)


class ResolveResponse(BaseModel):
    chain: list[ModelInfoResponse]


class UsageRecordResponse(BaseModel):
    id: uuid.UUID
    provider: str
    model: str
    prompt_tokens: int | None
    completion_tokens: int | None
    total_tokens: int | None
    latency_ms: int
    status: Literal["success", "failed"] | str
    created_at: datetime


class UsageSummaryResponse(BaseModel):
    calls: int
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    records: list[UsageRecordResponse]
