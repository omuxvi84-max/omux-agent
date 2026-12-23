"""Request and response schemas for the Phase 5 agent runtime."""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.assistant.agent.capabilities import AGENT_CAPABILITIES, AGENT_LIMITATIONS, AgentCapability
from app.assistant.agent.runtime import AgentRunResult


class CapabilitySchema(BaseModel):
    name: AgentCapability
    description: str
    available: bool = True


class CapabilitiesResponse(BaseModel):
    capabilities: list[CapabilitySchema]
    limitations: list[str]


class AgentRunRequestSchema(BaseModel):
    message: str = Field(min_length=1, max_length=10_000)
    conversation_id: uuid.UUID | None = None
    preferred_model: str | None = Field(default=None, max_length=120)


class AgentRunResponse(BaseModel):
    conversation_id: uuid.UUID
    task_id: uuid.UUID
    status: str
    content: str
    clarification_question: str | None = None
    steps: list[dict[str, str]]
    provider: str
    model: str
    fallbacks_used: int

    @classmethod
    def from_result(cls, result: AgentRunResult) -> AgentRunResponse:
        return cls(
            conversation_id=result.conversation_id,
            task_id=result.task_id,
            status=result.status,
            content=result.content,
            clarification_question=result.clarification_question,
            steps=result.steps,
            provider=result.provider,
            model=result.model,
            fallbacks_used=result.fallbacks_used,
        )


class ConversationSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    model_key: str
    pinned: bool
    created_at: datetime
    updated_at: datetime
    last_message_at: datetime


class ConversationCreateRequest(BaseModel):
    title: str | None = Field(default=None, max_length=120)


class MessageSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    conversation_id: uuid.UUID
    role: str
    content: str
    status: str
    model: str | None = None
    error: str | None = None
    created_at: datetime


class TaskSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    model_key: str
    status: str
    error: str | None = None
    created_at: datetime
    updated_at: datetime


def capabilities_response() -> CapabilitiesResponse:
    return CapabilitiesResponse(
        capabilities=[
            {
                "name": item.name,
                "description": item.description,
                "available": item.available,
            }
            for item in AGENT_CAPABILITIES
        ],
        limitations=list(AGENT_LIMITATIONS),
    )
