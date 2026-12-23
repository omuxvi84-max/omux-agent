"""Pydantic response schemas for the versioned API."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class ServiceInfo(BaseModel):
    """Basic service information returned by the root endpoint."""

    name: str
    environment: str
    api_version: str
    api_prefix: str
    status: Literal["ok"] = "ok"


class HealthResponse(BaseModel):
    """Liveness response: the application process is running and serving requests."""

    status: Literal["ok"] = "ok"
    name: str
    environment: str
    api_version: str
    timestamp: datetime


class DependencyStatus(BaseModel):
    """Readiness detail for an external dependency."""

    name: Literal["postgresql", "redis"]
    status: Literal["not_integrated", "healthy", "unhealthy"]
    detail: str


class ReadinessResponse(BaseModel):
    """Readiness response distinguishing app startup from dependency integration."""

    status: Literal["ready", "starting"]
    name: str
    environment: str
    api_version: str
    timestamp: datetime
    startup_complete: bool
    dependencies_integrated: bool
    dependencies: dict[str, DependencyStatus]
    detail: str


class ErrorDetail(BaseModel):
    """Machine-readable error code and human-readable message."""

    code: str
    message: str


class ErrorResponse(BaseModel):
    """Consistent error envelope for all API failures."""

    error: ErrorDetail
    path: str | None = None
