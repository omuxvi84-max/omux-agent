"""Central API router mounted under the configured version prefix."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.routes import agent, ai, health
from app.auth import routes as auth_routes

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(auth_routes.router)
api_router.include_router(ai.router)
api_router.include_router(agent.router)
