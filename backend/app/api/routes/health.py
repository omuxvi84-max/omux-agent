"""Liveness and readiness endpoints."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Request, Response, status

from app.api.schemas import DependencyStatus, HealthResponse, ReadinessResponse

router = APIRouter(tags=["health"])

# Dependencies are tracked explicitly so readiness never reports them as healthy
# before their integrations are implemented.
DEPENDENCIES: dict[str, DependencyStatus] = {
    "postgresql": DependencyStatus(
        name="postgresql",
        status="not_integrated",
        detail="PostgreSQL is not integrated yet; no connection is attempted.",
    ),
    "redis": DependencyStatus(
        name="redis",
        status="not_integrated",
        detail="Redis is not integrated in this backend foundation; no connection is attempted.",
    ),
}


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
    """Report application startup state and explicit dependency integration state."""
    settings = request.app.state.settings
    startup_complete = getattr(request.app.state, "started_at", None) is not None
    dependencies_integrated = all(item.status == "healthy" for item in DEPENDENCIES.values())
    response.status_code = (
        status.HTTP_200_OK if startup_complete else status.HTTP_503_SERVICE_UNAVAILABLE
    )
    return ReadinessResponse(
        status="ready" if startup_complete else "starting",
        name=settings.app_name,
        environment=settings.environment,
        api_version=settings.api_version,
        timestamp=datetime.now(UTC),
        startup_complete=startup_complete,
        dependencies_integrated=dependencies_integrated,
        dependencies=DEPENDENCIES,
        detail=(
            "Application started; PostgreSQL and Redis are not integrated yet."
            if startup_complete
            else "Application startup is not complete."
        ),
    )
