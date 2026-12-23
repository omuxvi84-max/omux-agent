"""Bounded internal plan execution with honest capability enforcement."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from app.assistant.agent.capabilities import AVAILABLE_CAPABILITIES, AgentCapability
from app.assistant.agent.planner import AgentPlan
from app.assistant.providers.capabilities import CompletionResponse

StepStatus = Literal["completed", "blocked", "clarification"]
RunStatus = Literal["completed", "needs_clarification", "partial"]


@dataclass(frozen=True, slots=True)
class StepOutcome:
    capability: str
    status: StepStatus
    detail: str

    def as_dict(self) -> dict[str, str]:
        return {
            "capability": self.capability,
            "status": self.status,
            "detail": self.detail,
        }


@dataclass(frozen=True, slots=True)
class ExecutionResult:
    status: RunStatus
    content: str
    steps: list[StepOutcome]
    clarification_question: str | None = None


class AgentExecutor:
    """Executes only declared internal steps; never fabricates external actions."""

    def execute(self, plan: AgentPlan, *, model_response: CompletionResponse) -> ExecutionResult:
        outcomes: list[StepOutcome] = []
        blocked: set[str] = set()

        for step in plan.steps:
            if step.capability not in AVAILABLE_CAPABILITIES:
                blocked.add(step.capability)
                outcomes.append(
                    StepOutcome(
                        capability=step.capability,
                        status="blocked",
                        detail="Capability is not available in this phase.",
                    )
                )
            elif step.capability == AgentCapability.CLARIFY.value:
                outcomes.append(
                    StepOutcome(
                        capability=step.capability,
                        status="clarification",
                        detail="User clarification requested.",
                    )
                )
            else:
                outcomes.append(
                    StepOutcome(
                        capability=step.capability,
                        status="completed",
                        detail="Internal step recorded.",
                    )
                )

        if plan.needs_clarification:
            question = plan.clarification_question or "Could you clarify what you need?"
            return ExecutionResult(
                status="needs_clarification",
                content=question,
                steps=outcomes,
                clarification_question=question,
            )

        content = (plan.response or model_response.content).strip()
        if blocked:
            note = (
                "Note: I did not perform any external action. The following requested "
                f"capabilities are not available yet: {', '.join(sorted(blocked))}."
            )
            content = f"{content}\n\n{note}".strip()
            return ExecutionResult(status="partial", content=content, steps=outcomes)

        return ExecutionResult(status="completed", content=content, steps=outcomes)
