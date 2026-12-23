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
from app.assistant.providers.registry import build_default_registry
from app.assistant.providers.router import ModelRouter
from app.auth.jwks import SupabaseTokenVerifier
from app.auth.supabase_client import SupabaseAuthClient
from app.core.config import Settings, get_settings
from app.core.logging import configure_logging
from app.core.redis import RedisClient
from app.database.session import Database

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Initialize infrastructure clients, mark startup state, and release them on exit."""
    settings: Settings = app.state.settings
    database = Database(settings.database_dsn.get_secret_value())
    redis_client = RedisClient(settings.redis_url.get_secret_value())
    supabase_auth = SupabaseAuthClient(
        base_url=settings.supabase_url,
        anon_key=settings.supabase_anon_key,
        timeout=settings.supabase_auth_timeout,
    )
    provider_registry = build_default_registry(settings)
    model_router = ModelRouter(provider_registry, fallback_enabled=settings.ai_fallback_enabled)
    app.state.database = database
    app.state.redis = redis_client
    app.state.supabase_auth = supabase_auth
    app.state.provider_registry = provider_registry
    app.state.model_router = model_router
    app.state.token_verifier = SupabaseTokenVerifier(
        jwks_url=settings.supabase_jwks_url_resolved,
        jwt_secret=(
            settings.supabase_jwt_secret.get_secret_value()
            if settings.supabase_jwt_secret
            else None
        ),
        issuer=settings.supabase_issuer,
        audience=settings.supabase_jwt_audience,
    )
    app.state.started_at = datetime.now(UTC)
    logger.info(
        "application_startup",
        extra={
            "service": settings.app_name,
            "environment": settings.environment,
            "api_prefix": settings.api_prefix,
            "database": settings.database_display_url,
            "redis": settings.redis_display_url,
            "celery_broker": settings.celery_broker_display_url,
            "celery_result_backend": settings.celery_result_display_url,
            "supabase_url": settings.supabase_url,
            "ai_providers": [info.name for info in provider_registry.providers()],
            "ai_models": len(provider_registry.models()),
        },
    )
    try:
        yield
    finally:
        await provider_registry.aclose()
        await supabase_auth.aclose()
        redis_client.close()
        database.dispose()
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
