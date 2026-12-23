"""Agent runtime orchestrating planning, execution, and persisted task state."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.assistant.agent.executor import AgentExecutor
from app.assistant.agent.planner import AgentPlanner
from app.assistant.providers.capabilities import ChatMessage, TextPart
from app.assistant.providers.errors import ProviderError
from app.database.models import AgentEvent, AgentTask, Conversation, Message


class AgentRuntimeError(Exception):
    """Sanitized runtime failure safe to surface through the API."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class AgentResourceNotFoundError(Exception):
    """Requested conversation or task does not belong to the caller."""


@dataclass(frozen=True, slots=True)
class AgentRunRequest:
    user_id: uuid.UUID
    message: str
    conversation_id: uuid.UUID | None = None
    preferred_model: str | None = None


@dataclass(frozen=True, slots=True)
class AgentRunResult:
    conversation_id: uuid.UUID
    task_id: uuid.UUID
    status: str
    content: str
    clarification_question: str | None
    steps: list[dict[str, str]]
    provider: str
    model: str
    fallbacks_used: int


class AgentRuntime:
    """Runs one user turn end-to-end with strict per-user data isolation."""

    def __init__(
        self,
        session: Session,
        planner: AgentPlanner,
        *,
        history_limit: int = 20,
    ) -> None:
        self._session = session
        self._planner = planner
        self._history_limit = history_limit
        self._executor = AgentExecutor()

    def create_conversation(self, *, user_id: uuid.UUID, title: str | None = None) -> Conversation:
        conversation = Conversation(
            user_id=user_id,
            title=(title or "New chat").strip()[:120] or "New chat",
        )
        self._session.add(conversation)
        self._session.commit()
        self._session.refresh(conversation)
        return conversation

    def list_conversations(self, *, user_id: uuid.UUID, limit: int = 50) -> list[Conversation]:
        stmt = (
            select(Conversation)
            .where(Conversation.user_id == user_id)
            .order_by(Conversation.last_message_at.desc(), Conversation.id.desc())
            .limit(limit)
        )
        return list(self._session.scalars(stmt).all())

    def get_messages(
        self, *, user_id: uuid.UUID, conversation_id: uuid.UUID, limit: int = 100
    ) -> list[Message]:
        self._require_conversation(user_id, conversation_id)
        stmt = (
            select(Message)
            .where(Message.user_id == user_id, Message.conversation_id == conversation_id)
            .order_by(Message.created_at.asc(), Message.id.asc())
            .limit(limit)
        )
        return list(self._session.scalars(stmt).all())

    def get_task(self, *, user_id: uuid.UUID, task_id: uuid.UUID) -> AgentTask:
        task = self._session.get(AgentTask, task_id)
        if task is None or task.user_id != user_id:
            raise AgentResourceNotFoundError("Task not found.")
        return task

    async def run(self, request: AgentRunRequest) -> AgentRunResult:
        conversation = (
            self._require_conversation(request.user_id, request.conversation_id)
            if request.conversation_id is not None
            else self.create_conversation(user_id=request.user_id, title=request.message[:120])
        )
        history = self._load_history(conversation.id, request.user_id)
        self._add_message(
            conversation_id=conversation.id,
            user_id=request.user_id,
            role="user",
            content=request.message,
        )
        task = AgentTask(
            user_id=request.user_id,
            title=request.message[:200],
            model_key="core",
            status="running",
        )
        self._session.add(task)
        self._session.commit()
        self._session.refresh(task)
        self._emit(
            user_id=request.user_id,
            conversation_id=conversation.id,
            event_type="run.started",
            detail={"task_id": str(task.id)},
        )

        try:
            plan, completion = await self._planner.plan(
                user_message=request.message,
                history=history,
                preferred_model=request.preferred_model,
            )
        except ProviderError:
            self._fail_run(task, conversation.id, request.user_id)
            raise AgentRuntimeError(
                "provider_failure", "The AI provider could not complete this request."
            ) from None

        execution = self._executor.execute(plan, model_response=completion.response)
        self._add_message(
            conversation_id=conversation.id,
            user_id=request.user_id,
            role="assistant",
            content=execution.content,
            model=completion.response.model,
        )
        for step in execution.steps:
            self._emit(
                user_id=request.user_id,
                conversation_id=conversation.id,
                event_type="step.recorded",
                detail=step.as_dict(),
            )
        if plan.used_direct_fallback:
            self._emit(
                user_id=request.user_id,
                conversation_id=conversation.id,
                event_type="plan.parse_fallback",
                detail={"reason": "invalid_structured_plan"},
            )

        task.status = execution.status
        task.result = execution.content[:10_000]
        conversation.last_message_at = datetime.now(UTC)
        conversation.updated_at = datetime.now(UTC)
        self._session.commit()
        self._emit(
            user_id=request.user_id,
            conversation_id=conversation.id,
            event_type="run.completed",
            detail={
                "task_id": str(task.id),
                "status": execution.status,
                "provider": completion.response.provider,
                "model": completion.response.model,
                "fallbacks_used": completion.fallbacks_used,
            },
        )
        return AgentRunResult(
            conversation_id=conversation.id,
            task_id=task.id,
            status=execution.status,
            content=execution.content,
            clarification_question=execution.clarification_question,
            steps=[step.as_dict() for step in execution.steps],
            provider=completion.response.provider,
            model=completion.response.model,
            fallbacks_used=completion.fallbacks_used,
        )

    def _require_conversation(self, user_id: uuid.UUID, conversation_id: uuid.UUID) -> Conversation:
        conversation = self._session.get(Conversation, conversation_id)
        if conversation is None or conversation.user_id != user_id:
            raise AgentResourceNotFoundError("Conversation not found.")
        return conversation

    def _load_history(self, conversation_id: uuid.UUID, user_id: uuid.UUID) -> list[ChatMessage]:
        stmt = (
            select(Message)
            .where(Message.user_id == user_id, Message.conversation_id == conversation_id)
            .order_by(Message.created_at.desc(), Message.id.desc())
            .limit(self._history_limit)
        )
        rows = list(self._session.scalars(stmt).all())
        return [
            ChatMessage(role=row.role, parts=[TextPart(text=row.content or "")])
            for row in reversed(rows)
            if (
                row.role in {"user", "assistant", "system"}
                and row.status == "complete"
                and row.content
            )
        ]

    def _add_message(
        self,
        *,
        conversation_id: uuid.UUID,
        user_id: uuid.UUID,
        role: str,
        content: str,
        model: str | None = None,
        status: str = "complete",
    ) -> Message:
        message = Message(
            conversation_id=conversation_id,
            user_id=user_id,
            role=role,
            content=content,
            status=status,
            model=model,
        )
        self._session.add(message)
        self._session.commit()
        self._session.refresh(message)
        return message

    def _emit(
        self,
        *,
        user_id: uuid.UUID,
        conversation_id: uuid.UUID,
        event_type: str,
        detail: dict[str, object],
    ) -> None:
        self._session.add(
            AgentEvent(
                user_id=user_id,
                conversation_id=conversation_id,
                type=event_type,
                detail=detail,
            )
        )
        self._session.commit()

    def _fail_run(self, task: AgentTask, conversation_id: uuid.UUID, user_id: uuid.UUID) -> None:
        self._add_message(
            conversation_id=conversation_id,
            user_id=user_id,
            role="assistant",
            content="",
            status="failed",
        )
        task.status = "failed"
        task.error = "provider_failure"
        self._session.commit()
        self._emit(
            user_id=user_id,
            conversation_id=conversation_id,
            event_type="run.failed",
            detail={"task_id": str(task.id), "reason": "provider_failure"},
        )
