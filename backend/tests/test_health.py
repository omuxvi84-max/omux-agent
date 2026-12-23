"""Tests for root, health, and readiness endpoints."""

from __future__ import annotations

from datetime import datetime

from fastapi.testclient import TestClient

from app.main import create_app
from tests.conftest import make_settings


def test_root_returns_service_information(client: TestClient) -> None:
    response = client.get("/")
    assert response.status_code == 200
    body = response.json()
    assert body == {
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


def test_readiness_reports_startup_without_false_dependency_claims(
    client: TestClient,
) -> None:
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
    assert body["dependencies_integrated"] is False
    assert set(body["dependencies"]) == {"postgresql", "redis"}
    for dependency in body["dependencies"].values():
        assert dependency["status"] == "not_integrated"
    assert "not integrated" in body["detail"]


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
            assert response.status_code == 200
            assert "top-secret-db-password" not in response.text
            assert "top-secret-redis-password" not in response.text
