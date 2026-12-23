"""Tests for Phase 5 core agent intelligence (planner, executor, runtime)."""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.assistant.agent.capabilities import AGENT_CAPABILITIES, AGENT_LIMITATIONS, AgentCapability
from app.assistant.agent.executor import AgentExecutor
from app.assistant.agent.planner import AgentPlan, AgentPlanner, PlanStep, parse_plan
from app.assistant.agent.runtime import (
    AgentResourceNotFoundError,
    AgentRunRequest,
    AgentRuntime,
    AgentRuntimeError,
)
from app.assistant.providers.capabilities import (
    Capability,
    CompletionRequest,
    CompletionResponse,
    TokenUsage,
)
from app.assistant.providers.errors import AllProvidersFailedError
from app.assistant.providers.registry import ModelSpec, ProviderRegistry
from app.assistant.providers.router import ModelRouter
from app.database.models import AgentEvent, AgentTask, Conversation, Message
from tests.conftest import make_sqlite_database


class FakeProvider:
    name = "fake"
    models: list = []

    def __init__(self, responses: list[str] | None = None) -> None:
        self.responses = list(responses or [])
        self.calls: list[CompletionRequest] = []

    async def complete(
        self, *, model: str, request: CompletionRequest, capabilities
    ) -> CompletionResponse:
        self.calls.append(request)
        content = self.responses.pop(0) if self.responses else '{"response": "ok", "steps": []}'
        return CompletionResponse(
            content=content,
            model="fake-model",
            provider="fake",
            usage=TokenUsage(),
            latency_ms=5,
        )

    async def aclose(self) -> None:
        return None


class FailingRouter:
    async def complete(self, request: CompletionRequest, preferred_model=None):
        raise AllProvidersFailedError("all providers failed")


@pytest.fixture
def db_session():
    database = make_sqlite_database()
    with database.session() as session:
        yield session


def _runtime(db_session: Session, responses: list[str] | None = None):
    provider = FakeProvider(responses)
    registry = ProviderRegistry()
    registry.register_provider(provider)
    registry.register_model(
        ModelSpec(id="fake-model", provider="fake", capabilities=frozenset({Capability.TEXT}))
    )
    router = ModelRouter(registry, fallback_enabled=False)
    return AgentRuntime(db_session, AgentPlanner(router)), provider


def test_capabilities_are_declared_and_honest():
    names = {item.name for item in AGENT_CAPABILITIES}
    assert names == {AgentCapability.CONVERSE, AgentCapability.PLAN, AgentCapability.CLARIFY}
    assert AGENT_LIMITATIONS
    assert "External tools and API integrations are not enabled." in AGENT_LIMITATIONS


@pytest.mark.parametrize(
    ("text", "expected_response", "fallback"),
    [
        ('{"response": "hello", "steps": []}', "hello", False),
        ('```json\n{"response": "world", "steps": []}\n```', "world", False),
        ("plain text response", "plain text response", True),
        ("{}", "{}", True),
    ],
)
def test_parse_plan_handles_valid_and_invalid_json(
    text: str, expected_response: str, fallback: bool
):
    plan = parse_plan(text)
    assert plan.response == expected_response
    assert plan.used_direct_fallback is fallback


def test_executor_blocks_unavailable_capabilities():
    plan = AgentPlan(
        response="I cannot send email.",
        steps=[
            PlanStep(capability="plan", instruction="think"),
            PlanStep(capability="send_email", instruction="send"),
        ],
    )
    response = CompletionResponse(
        content="I cannot send email.", model="m", provider="p", usage=TokenUsage(), latency_ms=1
    )
    result = AgentExecutor().execute(plan, model_response=response)
    assert result.status == "partial"
    assert "not available yet" in result.content
    assert [step.status for step in result.steps] == ["completed", "blocked"]


def test_executor_returns_clarification_without_fabricating():
    plan = AgentPlan(
        needs_clarification=True,
        clarification_question="Which project?",
        steps=[PlanStep(capability="clarify", instruction="ask")],
    )
    response = CompletionResponse(
        content="", model="m", provider="p", usage=TokenUsage(), latency_ms=1
    )
    result = AgentExecutor().execute(plan, model_response=response)
    assert result.status == "needs_clarification"
    assert result.content == "Which project?"
    assert result.clarification_question == "Which project?"


@pytest.mark.anyio
async def test_runtime_persists_conversation_messages_events_and_tasks(db_session: Session):
    runtime, provider = _runtime(
        db_session,
        [
            '{"response": "Hello from agent", '
            '"steps": [{"capability": "plan", "instruction": "think"}]}'
        ],
    )
    user_id = uuid.uuid4()
    result = await runtime.run(AgentRunRequest(user_id=user_id, message="Hi there"))

    assert result.status == "completed"
    assert result.content == "Hello from agent"
    assert result.provider == "fake"
    assert result.model == "fake-model"
    assert len(result.steps) == 1
    assert provider.calls[0].messages[0].role == "system"
    assert provider.calls[0].messages[-1].parts[0].text == "Hi there"

    conversations = list(db_session.scalars(select(Conversation)).all())
    messages = list(db_session.scalars(select(Message)).all())
    tasks = list(db_session.scalars(select(AgentTask)).all())
    events = list(db_session.scalars(select(AgentEvent)).all())
    assert len(conversations) == 1
    assert conversations[0].user_id == user_id
    assert len(messages) == 2
    assert [m.role for m in messages] == ["user", "assistant"]
    assert len(tasks) == 1 and tasks[0].status == "completed"
    assert {"run.started", "step.recorded", "run.completed"} <= {e.type for e in events}


@pytest.mark.anyio
async def test_runtime_continues_conversation_with_recent_history(db_session: Session):
    runtime, provider = _runtime(
        db_session,
        ['{"response": "First", "steps": []}', '{"response": "Second", "steps": []}'],
    )
    user_id = uuid.uuid4()
    first = await runtime.run(AgentRunRequest(user_id=user_id, message="First prompt"))
    second = await runtime.run(
        AgentRunRequest(
            user_id=user_id, message="Second prompt", conversation_id=first.conversation_id
        )
    )
    assert first.conversation_id == second.conversation_id
    roles = [m.role for m in provider.calls[1].messages]
    assert roles == ["system", "user", "assistant", "user"]


@pytest.mark.anyio
async def test_runtime_enforces_user_isolation(db_session: Session):
    runtime, _ = _runtime(db_session, ['{"response": "Private", "steps": []}'])
    alice = uuid.uuid4()
    bob = uuid.uuid4()
    run = await runtime.run(AgentRunRequest(user_id=alice, message="Secret"))
    with pytest.raises(AgentResourceNotFoundError):
        runtime.get_messages(user_id=bob, conversation_id=run.conversation_id)
    with pytest.raises(AgentResourceNotFoundError):
        runtime.get_task(user_id=bob, task_id=run.task_id)
    with pytest.raises(AgentResourceNotFoundError):
        await runtime.run(
            AgentRunRequest(user_id=bob, message="Intrude", conversation_id=run.conversation_id)
        )


@pytest.mark.anyio
async def test_runtime_records_failure_without_leaking_provider_error(db_session: Session):
    runtime = AgentRuntime(db_session, AgentPlanner(FailingRouter()))  # type: ignore[arg-type]
    user_id = uuid.uuid4()
    with pytest.raises(AgentRuntimeError) as exc:
        await runtime.run(AgentRunRequest(user_id=user_id, message="Break"))
    assert exc.value.code == "provider_failure"
    assert "all providers failed" not in exc.value.message
    tasks = list(db_session.scalars(select(AgentTask)).all())
    assert tasks[0].status == "failed"
    events = list(db_session.scalars(select(AgentEvent)).all())
    assert "run.failed" in {e.type for e in events}


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"
