"""AI provider metadata, model resolution, direct completions, and usage endpoints."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.api.schemas_ai import (
    CompletionApiRequest,
    CompletionApiResponse,
    ModelInfoResponse,
    ProviderInfoResponse,
    ResolveRequest,
    ResolveResponse,
    UsageRecordResponse,
    UsageSummaryResponse,
)
from app.assistant.providers.capabilities import CompletionRequest
from app.assistant.providers.registry import ModelSpec
from app.assistant.usage import UsageService
from app.auth.dependencies import get_current_user
from app.auth.jwks import AuthenticatedUser
from app.database.session import get_session

router = APIRouter(prefix="/ai", tags=["ai"])


def _model_info(spec: ModelSpec) -> ModelInfoResponse:
    return ModelInfoResponse(
        id=spec.id,
        provider=spec.provider,
        capabilities=sorted(spec.capabilities),
        priority=spec.priority,
    )


@router.get("/providers", response_model=list[ProviderInfoResponse])
def list_providers(request: Request) -> list[ProviderInfoResponse]:
    """List configured providers and their aggregate capabilities (no secrets)."""
    registry = request.app.state.provider_registry
    return [
        ProviderInfoResponse(
            name=info.name,
            enabled=info.enabled,
            capabilities=sorted(info.capabilities),
        )
        for info in registry.providers()
    ]


@router.get("/models", response_model=list[ModelInfoResponse])
def list_models(request: Request) -> list[ModelInfoResponse]:
    """List registered models in routing priority order."""
    return [_model_info(spec) for spec in request.app.state.provider_registry.models()]


@router.post("/resolve", response_model=ResolveResponse)
def resolve_models(
    payload: ResolveRequest,
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
) -> ResolveResponse:
    """Preview the ordered fallback chain for required capabilities."""
    chain = request.app.state.provider_registry.candidates(
        payload.required_capabilities, preferred_model=payload.preferred_model
    )
    return ResolveResponse(chain=[_model_info(spec) for spec in chain])


@router.post("/complete", response_model=CompletionApiResponse)
async def complete(
    payload: CompletionApiRequest,
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
) -> CompletionApiResponse:
    """Execute a direct, provider-independent completion with fallback and usage logging."""
    completion_request = CompletionRequest(
        messages=payload.messages,
        max_tokens=payload.max_tokens,
        temperature=payload.temperature,
        required_capabilities=payload.required_capabilities,
    )
    result = await request.app.state.model_router.complete(
        completion_request, preferred_model=payload.model
    )
    UsageService(session).record(user_id=current_user.id, result=result)
    response = result.response
    return CompletionApiResponse(
        provider=response.provider,
        model=response.model,
        content=response.content,
        usage=response.usage,
        latency_ms=response.latency_ms,
        providers_tried=result.providers_tried,
        fallbacks_used=result.fallbacks_used,
    )


@router.get("/usage", response_model=UsageSummaryResponse)
def get_usage(
    request: Request,
    current_user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    session: Annotated[Session, Depends(get_session)],
    limit: int = Query(default=50, ge=1, le=200),
) -> UsageSummaryResponse:
    """Return the authenticated user's provider usage records and totals."""
    service = UsageService(session)
    totals = service.totals_for_user(current_user.id)
    records = service.list_for_user(current_user.id, limit=limit)
    return UsageSummaryResponse(
        **totals,
        records=[
            UsageRecordResponse(
                id=row.id,
                provider=row.provider,
                model=row.model,
                prompt_tokens=row.prompt_tokens,
                completion_tokens=row.completion_tokens,
                total_tokens=row.total_tokens,
                latency_ms=row.latency_ms,
                status=row.status,
                created_at=row.created_at,
            )
            for row in records
        ],
    )
