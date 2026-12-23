"""Tests for root, health, and readiness endpoints."""

from __future__ import annotations

from datetime import datetime

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.main import create_app
from tests.conftest import make_settings, set_dependency_health


def test_root_returns_service_information(client: TestClient) -> None:
    response = client.get("/")
    assert response.status_code == 200
    assert response.json() == {
        "name": "omux-agent",
        "environment": "local",
        "api_version": "v1",
        "api_prefix": "/api/v1",
        "status": "ok",
    }
    assert "password" not in response.text


def test_health_returns_liveness_status(client: TestClient) -> None:
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"status", "name", "environment", "api_version", "timestamp"}
    assert body["status"] == "ok"
    assert body["name"] == "omux-agent"
    assert body["environment"] == "local"
    assert body["api_version"] == "v1"
    assert datetime.fromisoformat(body["timestamp"]).tzinfo is not None


def test_readiness_reports_healthy_dependencies(app: FastAPI, client: TestClient) -> None:
    set_dependency_health(app, postgres=True, redis=True)
    response = client.get("/api/v1/health/ready")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {
        "status",
        "name",
        "environment",
        "api_version",
        "timestamp",
        "startup_complete",
        "dependencies_integrated",
        "dependencies",
        "detail",
    }
    assert body["status"] == "ready"
    assert body["startup_complete"] is True
    assert body["dependencies_integrated"] is True
    assert set(body["dependencies"]) == {"postgresql", "redis"}
    assert all(item["status"] == "healthy" for item in body["dependencies"].values())


def test_readiness_degrades_when_postgres_unavailable(app: FastAPI, client: TestClient) -> None:
    set_dependency_health(app, postgres=False, redis=True)
    response = client.get("/api/v1/health/ready")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "degraded"
    assert body["startup_complete"] is True
    assert body["dependencies_integrated"] is False
    assert body["dependencies"]["postgresql"]["status"] == "unhealthy"
    assert body["dependencies"]["redis"]["status"] == "healthy"


def test_readiness_degrades_when_redis_unavailable(app: FastAPI, client: TestClient) -> None:
    set_dependency_health(app, postgres=True, redis=False)
    response = client.get("/api/v1/health/ready")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "degraded"
    assert body["dependencies_integrated"] is False
    assert body["dependencies"]["redis"]["status"] == "unhealthy"


def test_readiness_before_startup_returns_503_and_starting() -> None:
    # Without entering the lifespan context, startup has not completed.
    client = TestClient(create_app(make_settings()))
    response = client.get("/api/v1/health/ready")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "starting"
    assert body["startup_complete"] is False
    assert body["dependencies_integrated"] is False


def test_responses_never_expose_database_or_redis_credentials() -> None:
    settings = make_settings(
        postgres_password="top-secret-db-password",
        redis_url="rediss://:top-secret-redis-password@cache.example.com:6380/0",
    )
    with TestClient(create_app(settings)) as client:
        for path in ("/", "/api/v1/health", "/api/v1/health/ready"):
            response = client.get(path)
            assert response.status_code in (200, 503)
            assert "top-secret-db-password" not in response.text
            assert "top-secret-redis-password" not in response.text
