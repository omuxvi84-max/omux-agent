"""Consistent error handling for the FastAPI application."""

from __future__ import annotations

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.schemas import ErrorDetail, ErrorResponse
from app.assistant.agent.runtime import AgentRuntimeError
from app.assistant.providers.errors import (
    AllProvidersFailedError,
    NoAvailableModelError,
    ProviderAuthError,
    ProviderCapabilityError,
    ProviderError,
    ProviderInvalidRequestError,
    ProviderRateLimitError,
    ProviderUnavailableError,
)
from app.auth.errors import SupabaseAuthError

logger = logging.getLogger(__name__)

STATUS_CODES = {
    400: "bad_request",
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    413: "payload_too_large",
    422: "validation_error",
    429: "too_many_requests",
    500: "internal_error",
    503: "service_unavailable",
}

PROVIDER_STATUS = {
    ProviderCapabilityError: 400,
    ProviderInvalidRequestError: 400,
    NoAvailableModelError: 400,
    ProviderRateLimitError: 429,
    ProviderAuthError: 502,
    ProviderUnavailableError: 502,
    AllProvidersFailedError: 502,
}


def _json_error(
    request: Request,
    status_code: int,
    code: str,
    message: str,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    body = ErrorResponse(
        error=ErrorDetail(code=code, message=message),
        path=request.url.path,
    )
    return JSONResponse(
        status_code=status_code,
        content=body.model_dump(mode="json"),
        headers=headers,
    )


def register_exception_handlers(app: FastAPI) -> None:
    """Attach uniform, credential-safe error responses."""

    @app.exception_handler(StarletteHTTPException)
    async def http_exception_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        code = STATUS_CODES.get(exc.status_code, f"http_{exc.status_code}")
        return _json_error(request, exc.status_code, code, str(exc.detail), exc.headers)

    @app.exception_handler(SupabaseAuthError)
    async def supabase_auth_error_handler(request: Request, exc: SupabaseAuthError) -> JSONResponse:
        logger.warning(
            "supabase_auth_error", extra={"status": exc.status_code, "reason": exc.message}
        )
        return _json_error(request, exc.status_code, "supabase_auth_error", exc.message)

    @app.exception_handler(RequestValidationError)
    async def validation_exception_handler(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        # Deliberately omit submitted values so credentials cannot be echoed back.
        logger.warning("request_validation_failed", extra={"path": request.url.path})
        return _json_error(request, 422, "validation_error", "Request validation failed.")

    @app.exception_handler(ProviderError)
    async def provider_error_handler(request: Request, exc: ProviderError) -> JSONResponse:
        status_code = PROVIDER_STATUS.get(type(exc), 502)
        logger.warning(
            "ai_provider_error",
            extra={"code": exc.code, "provider": exc.provider, "status": status_code},
        )
        return _json_error(request, status_code, exc.code, exc.message)

    @app.exception_handler(AgentRuntimeError)
    async def agent_runtime_error_handler(request: Request, exc: AgentRuntimeError) -> JSONResponse:
        logger.error("agent_runtime_error", extra={"code": exc.code, "path": request.url.path})
        return _json_error(request, 502, exc.code, exc.message)

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        logger.exception("unhandled_exception", extra={"path": request.url.path})
        return _json_error(request, 500, "internal_error", "Internal server error.")
