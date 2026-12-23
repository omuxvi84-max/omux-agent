"""Phase 5 core agent runtime HTTP routes."""

from __future__ import annotations

import logging
import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.api.errors import ErrorResponse
from app.api.schemas_agent import (
    AgentRunRequestSchema,
    AgentRunResponse,
    CapabilitiesResponse,
    ConversationCreateRequest,
    ConversationSummary,
    MessageSchema,
    TaskSummary,
    capabilities_response,
)
from app.assistant.agent.planner import AgentPlanner
from app.assistant.agent.runtime import (
    AgentResourceNotFoundError,
    AgentRunRequest,
    AgentRuntime,
    AgentRuntimeError,
)
from app.auth.dependencies import get_current_user
from app.auth.jwks import AuthenticatedUser
from app.database.session import get_session

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/agent", tags=["agent"])

DbSession = Annotated[Session, Depends(get_session)]
AuthUser = Annotated[AuthenticatedUser, Depends(get_current_user)]


def get_agent_runtime(db: DbSession, request: Request) -> AgentRuntime:
    return AgentRuntime(db, AgentPlanner(request.app.state.model_router))


AgentRuntimeDep = Annotated[AgentRuntime, Depends(get_agent_runtime)]


def _not_found(exc: AgentResourceNotFoundError) -> HTTPException:
    return HTTPException(status_code=404, detail=str(exc))


def _parse_uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid identifier.") from None


@router.get(
    "/capabilities",
    response_model=CapabilitiesResponse,
    responses={401: {"model": ErrorResponse}},
)
async def get_capabilities(_user: AuthUser) -> CapabilitiesResponse:
    """Declare real capabilities and hard limitations — never invent features."""
    return capabilities_response()


@router.post(
    "/conversations",
    response_model=ConversationSummary,
    status_code=status.HTTP_201_CREATED,
    responses={401: {"model": ErrorResponse}},
)
def create_conversation(
    payload: ConversationCreateRequest, runtime: AgentRuntimeDep, user: AuthUser
) -> ConversationSummary:
    conversation = runtime.create_conversation(user_id=user.id, title=payload.title)
    return ConversationSummary.model_validate(conversation)


@router.get(
    "/conversations",
    response_model=list[ConversationSummary],
    responses={401: {"model": ErrorResponse}},
)
def list_conversations(runtime: AgentRuntimeDep, user: AuthUser) -> list[ConversationSummary]:
    rows = runtime.list_conversations(user_id=user.id)
    return [ConversationSummary.model_validate(row) for row in rows]


@router.get(
    "/conversations/{conversation_id}/messages",
    response_model=list[MessageSchema],
    responses={401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}},
)
def get_messages(
    conversation_id: str, runtime: AgentRuntimeDep, user: AuthUser
) -> list[MessageSchema]:
    try:
        rows = runtime.get_messages(user_id=user.id, conversation_id=_parse_uuid(conversation_id))
    except AgentResourceNotFoundError as exc:
        raise _not_found(exc) from None
    return [MessageSchema.model_validate(row) for row in rows]


@router.post(
    "/run",
    response_model=AgentRunResponse,
    responses={
        400: {"model": ErrorResponse},
        401: {"model": ErrorResponse},
        404: {"model": ErrorResponse},
        502: {"model": ErrorResponse},
    },
)
async def run_agent(
    payload: AgentRunRequestSchema, runtime: AgentRuntimeDep, user: AuthUser
) -> AgentRunResponse:
    """Plan, execute, and persist one agent turn using configured providers."""
    try:
        result = await runtime.run(
            AgentRunRequest(
                user_id=user.id,
                message=payload.message,
                conversation_id=payload.conversation_id,
                preferred_model=payload.preferred_model,
            )
        )
    except AgentResourceNotFoundError as exc:
        raise _not_found(exc) from None
    except AgentRuntimeError as exc:
        logger.error("agent.run_failed", extra={"code": exc.code, "user_id": str(user.id)})
        raise
    return AgentRunResponse.from_result(result)


@router.get(
    "/tasks/{task_id}",
    response_model=TaskSummary,
    responses={401: {"model": ErrorResponse}, 404: {"model": ErrorResponse}},
)
def get_task(task_id: str, runtime: AgentRuntimeDep, user: AuthUser) -> TaskSummary:
    try:
        task = runtime.get_task(user_id=user.id, task_id=_parse_uuid(task_id))
    except AgentResourceNotFoundError as exc:
        raise _not_found(exc) from None
    return TaskSummary.model_validate(task)
