"""Declared agent capabilities and hard limitations (never invented)."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum


class AgentCapability(StrEnum):
    """Only capabilities actually implemented in the current phase."""

    CONVERSE = "converse"
    PLAN = "plan"
    CLARIFY = "clarify"


@dataclass(frozen=True, slots=True)
class CapabilityDescriptor:
    name: AgentCapability
    description: str
    available: bool = True


AGENT_CAPABILITIES: tuple[CapabilityDescriptor, ...] = (
    CapabilityDescriptor(
        AgentCapability.CONVERSE,
        "Respond conversationally using configured AI providers with capability-aware fallback.",
    ),
    CapabilityDescriptor(
        AgentCapability.PLAN,
        "Decompose a request into a bounded internal plan of at most six steps.",
    ),
    CapabilityDescriptor(
        AgentCapability.CLARIFY,
        "Ask the user a clarifying question when a request is ambiguous.",
    ),
)

AGENT_LIMITATIONS: tuple[str, ...] = (
    "External tools and API integrations are not enabled.",
    "Autonomous external actions and approval-gated execution are not enabled.",
    "Long-term or semantic memory is not enabled; only recent conversation context is used.",
    "Voice streaming is not enabled.",
    "Model-generated text never grants authorization or proves an action occurred.",
)

AVAILABLE_CAPABILITIES: frozenset[str] = frozenset(
    descriptor.name.value for descriptor in AGENT_CAPABILITIES if descriptor.available
)


def build_system_prompt() -> str:
    """Build a strict prompt that states real capabilities and output contract."""
    capability_list = "\n".join(
        f"- {descriptor.name.value}: {descriptor.description}" for descriptor in AGENT_CAPABILITIES
    )
    limitations = "\n".join(f"- {item}" for item in AGENT_LIMITATIONS)
    return (
        "You are OMUX Agent, a personal AI assistant.\n"
        "Available capabilities:\n"
        f"{capability_list}\n"
        "Hard limitations:\n"
        f"{limitations}\n"
        "Never claim to have performed an action, sent a message, modified a file, "
        "or accessed external data.\n"
        "Respond ONLY with a single JSON object using this exact shape:\n"
        '{"needs_clarification": false, "clarification_question": null, '
        '"response": "your helpful answer", '
        '"steps": [{"capability": "converse", "instruction": "short internal step"}]}\n'
        'Valid step capabilities: "converse", "plan", "clarify". At most 6 steps.\n'
        "If the request is genuinely ambiguous, set needs_clarification to true, "
        "provide clarification_question, and leave response null.\n"
        "Do not include markdown fences or commentary outside the JSON object."
    )
