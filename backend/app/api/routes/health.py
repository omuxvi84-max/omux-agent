"""Liveness and readiness endpoints."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Request, Response, status

from app.api.schemas import DependencyStatus, HealthResponse, ReadinessResponse

router = APIRouter(tags=["health"])

DependencyName = Literal["postgresql", "redis"]


def _dependency_status(name: DependencyName, healthy: bool) -> DependencyStatus:
    return DependencyStatus(
        name=name,
        status="healthy" if healthy else "unhealthy",
        detail=f"{name} connection check {'succeeded' if healthy else 'failed'}.",
    )


@router.get("/health", response_model=HealthResponse)
def get_health(request: Request) -> HealthResponse:
    """Report application liveness without checking external dependencies."""
    settings = request.app.state.settings
    return HealthResponse(
        name=settings.app_name,
        environment=settings.environment,
        api_version=settings.api_version,
        timestamp=datetime.now(UTC),
    )


@router.get("/health/ready", response_model=ReadinessResponse)
def get_readiness(request: Request, response: Response) -> ReadinessResponse:
    """Report application startup and live PostgreSQL/Redis dependency state."""
    settings = request.app.state.settings
    startup_complete = getattr(request.app.state, "started_at", None) is not None

    postgres_ok = bool(request.app.state.database.check_health()) if startup_complete else False
    redis_ok = bool(request.app.state.redis.check_health()) if startup_complete else False
    dependencies = {
        "postgresql": _dependency_status("postgresql", postgres_ok),
        "redis": _dependency_status("redis", redis_ok),
    }
    dependencies_integrated = postgres_ok and redis_ok

    if not startup_complete:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        ready_status = "starting"
        detail = "Application startup is not complete."
    elif dependencies_integrated:
        response.status_code = status.HTTP_200_OK
        ready_status = "ready"
        detail = "Application and dependencies are ready."
    else:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        ready_status = "degraded"
        detail = "Application started, but one or more dependencies are unavailable."

    return ReadinessResponse(
        status=ready_status,
        name=settings.app_name,
        environment=settings.environment,
        api_version=settings.api_version,
        timestamp=datetime.now(UTC),
        startup_complete=startup_complete,
        dependencies_integrated=dependencies_integrated,
        dependencies=dependencies,
        detail=detail,
    )
