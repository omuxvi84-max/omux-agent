"""FastAPI application factory, lifecycle, and root endpoint."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime

from fastapi import FastAPI, Request

from app.api.errors import register_exception_handlers
from app.api.router import api_router
from app.api.schemas import ServiceInfo
from app.core.config import Settings, get_settings
from app.core.logging import configure_logging

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Log startup/shutdown and mark lifecycle state; no external connections yet."""
    settings: Settings = app.state.settings
    logger.info(
        "application_startup",
        extra={
            "service": settings.app_name,
            "environment": settings.environment,
            "api_prefix": settings.api_prefix,
            "database": settings.database_display_url,
            "redis": settings.redis_display_url,
        },
    )
    app.state.started_at = datetime.now(UTC)
    try:
        yield
    finally:
        logger.info("application_shutdown", extra={"service": settings.app_name})


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build and validate a configured FastAPI application."""
    settings = settings if settings is not None else get_settings()
    configure_logging(settings.log_level)

    app = FastAPI(
        title=settings.app_name,
        description="OMUX Agent HTTP API",
        version=settings.api_version,
        debug=settings.debug,
        root_path=settings.api_root_path,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.started_at = None
    app.include_router(api_router, prefix=settings.api_prefix)
    register_exception_handlers(app)

    @app.get("/", response_model=ServiceInfo, tags=["service"])
    def get_root(request: Request) -> ServiceInfo:
        current: Settings = request.app.state.settings
        return ServiceInfo(
            name=current.app_name,
            environment=current.environment,
            api_version=current.api_version,
            api_prefix=current.api_prefix,
        )

    return app


app = create_app()
