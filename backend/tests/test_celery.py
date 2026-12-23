"""Tests for Celery application configuration and baseline task."""

from __future__ import annotations

from app.core.celery import celery_app, create_celery_app
from tests.conftest import make_settings


def test_celery_configuration_uses_validated_settings() -> None:
    settings = make_settings(
        celery_broker_url="rediss://:broker-secret@broker.internal:6380/1",
        celery_result_backend="rediss://:result-secret@broker.internal:6380/2",
    )
    app = create_celery_app(settings)
    assert app.main == "omux"
    assert app.conf.broker_url == settings.celery_broker_url.get_secret_value()
    assert app.conf.result_backend == settings.celery_result_backend.get_secret_value()
    assert app.conf.task_serializer == "json"
    assert app.conf.result_serializer == "json"
    assert app.conf.enable_utc is True


def test_baseline_ping_task_is_registered_and_functional() -> None:
    assert "omux.health.ping" in celery_app.tasks
    assert celery_app.tasks["omux.health.ping"].run() == {"status": "ok", "service": "omux"}
