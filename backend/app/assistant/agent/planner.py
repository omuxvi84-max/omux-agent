"""Structured planning over the provider-independent model router."""

from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from app.assistant.agent.capabilities import build_system_prompt
from app.assistant.providers.capabilities import (
    ChatMessage,
    CompletionRequest,
    CompletionResult,
    TextPart,
)
from app.assistant.providers.router import ModelRouter

MAX_PLAN_STEPS = 6


class PlanStep(BaseModel):
    capability: str = Field(min_length=1, max_length=100)
    instruction: str = Field(min_length=1, max_length=1000)


class AgentPlan(BaseModel):
    needs_clarification: bool = False
    clarification_question: str | None = Field(default=None, max_length=500)
    response: str | None = Field(default=None, max_length=20_000)
    steps: list[PlanStep] = Field(default_factory=list, max_length=MAX_PLAN_STEPS)
    used_direct_fallback: bool = False

    def model_post_init(self, context: object) -> None:
        if self.needs_clarification and not self.clarification_question:
            raise ValueError("Clarification requires a question.")
        if not self.needs_clarification and self.response is None:
            raise ValueError("A response is required unless clarifying.")


def _extract_json_object(text: str) -> dict[str, Any] | None:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.strip("`").removeprefix("json").strip()
    candidates = [cleaned]
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start != -1 and end > start:
        candidates.append(cleaned[start : end + 1])
    for candidate in candidates:
        try:
            value = json.loads(candidate)
        except ValueError:
            continue
        if isinstance(value, dict):
            return value
    return None


def parse_plan(content: str) -> AgentPlan:
    """Parse structured JSON plan; fall back to an honest direct response."""
    data = _extract_json_object(content)
    if data is None:
        return AgentPlan(response=content, used_direct_fallback=True)
    try:
        return AgentPlan.model_validate(data)
    except ValidationError:
        return AgentPlan(response=content, used_direct_fallback=True)


class AgentPlanner:
    """Produces a bounded, validated plan using the configured model router."""

    def __init__(self, router: ModelRouter) -> None:
        self._router = router

    async def plan(
        self,
        *,
        user_message: str,
        history: list[ChatMessage],
        preferred_model: str | None = None,
    ) -> tuple[AgentPlan, CompletionResult]:
        messages = [
            ChatMessage(role="system", parts=[TextPart(text=build_system_prompt())]),
            *history,
            ChatMessage(role="user", parts=[TextPart(text=user_message)]),
        ]
        result = await self._router.complete(
            CompletionRequest(messages=messages, max_tokens=700, temperature=0.2),
            preferred_model=preferred_model,
        )
        return parse_plan(result.response.content), result
