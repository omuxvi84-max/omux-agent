"""Celery application shared by the backend, task worker, and scheduler."""

from __future__ import annotations

from celery import Celery

from app.core.config import Settings, get_settings


def baseline_ping() -> dict[str, str]:
    """Baseline task used to verify that the worker and broker are functional."""
    return {"status": "ok", "service": "omux"}


def create_celery_app(settings: Settings | None = None) -> Celery:
    """Build a configured Celery app with JSON serialization."""
    settings = settings if settings is not None else get_settings()
    app = Celery(
        "omux",
        broker=settings.celery_broker_url.get_secret_value(),
        backend=settings.celery_result_backend.get_secret_value(),
    )
    app.conf.update(
        task_serializer="json",
        result_serializer="json",
        accept_content=["json"],
        result_expires=3600,
        timezone="UTC",
        enable_utc=True,
        task_track_started=True,
        worker_prefetch_multiplier=1,
    )
    return app


celery_app = create_celery_app()
celery_app.task(name="omux.health.ping")(baseline_ping)
