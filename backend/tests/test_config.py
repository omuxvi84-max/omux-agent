"""Tests for centralized configuration and validation."""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from tests.conftest import make_settings


def test_defaults_are_safe_and_valid() -> None:
    settings = make_settings()
    assert settings.app_name == "omux-agent"
    assert settings.environment == "local"
    assert settings.debug is False
    assert settings.api_host == "0.0.0.0"
    assert settings.api_port == 8000
    assert settings.api_version == "v1"
    assert settings.api_prefix == "/api/v1"
    assert settings.log_level == "INFO"


def test_environment_variables_override_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_NAME", "omux-custom")
    monkeypatch.setenv("ENVIRONMENT", "staging")
    monkeypatch.setenv("API_PORT", "9000")
    monkeypatch.setenv("API_VERSION", "V2")
    monkeypatch.setenv("LOG_LEVEL", "warning")

    settings = Settings(_env_file=None)
    assert settings.app_name == "omux-custom"
    assert settings.environment == "staging"
    assert settings.api_port == 9000
    assert settings.api_version == "v2"
    assert settings.api_prefix == "/api/v2"
    assert settings.log_level == "WARNING"


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        ({"api_port": 0}, "api_port"),
        ({"api_port": 65536}, "api_port"),
        ({"postgres_port": 70000}, "postgres_port"),
        ({"environment": "prod"}, "environment"),
        ({"log_level": "VERBOSE"}, "log_level"),
        ({"api_version": "1"}, "api_version"),
        ({"database_url": "mysql://user:pass@localhost/db"}, "database_url"),
        ({"redis_url": "http://localhost:6379"}, "redis_url"),
        ({"celery_broker_url": "amqp://localhost"}, "Redis URLs"),
        ({"celery_result_backend": "http://localhost:6379"}, "Redis URLs"),
    ],
)
def test_invalid_configuration_fails_at_startup(
    overrides: dict[str, object], expected: str
) -> None:
    with pytest.raises(ValidationError, match=expected):
        make_settings(**overrides)


def test_production_rejects_debug_weak_credentials_and_insecure_redis() -> None:
    tls_urls = {
        "redis_url": "rediss://cache.example.com:6380/0",
        "celery_broker_url": "rediss://cache.example.com:6380/1",
        "celery_result_backend": "rediss://cache.example.com:6380/2",
    }
    production_defaults = {
        **tls_urls,
        "postgres_password": "strong",
        "supabase_url": "https://omux.supabase.co",
        "supabase_anon_key": "public-anon-key",
    }
    with pytest.raises(ValidationError, match="DEBUG must be false"):
        make_settings(environment="production", debug=True, **production_defaults)

    weak_db = {k: v for k, v in production_defaults.items() if k != "postgres_password"}
    with pytest.raises(ValidationError, match="Database credentials"):
        make_settings(environment="production", **weak_db)

    for field in tls_urls:
        with pytest.raises(ValidationError, match="TLS"):
            make_settings(
                environment="production",
                **{
                    **production_defaults,
                    field: tls_urls[field].replace("rediss://", "redis://"),
                },
            )

    valid = make_settings(environment="production", **production_defaults)
    assert valid.environment == "production"


def test_celery_url_defaults_and_masking() -> None:
    settings = make_settings(
        celery_broker_url="rediss://:broker-secret@broker.internal:6380/1",
        celery_result_backend="rediss://:result-secret@broker.internal:6380/2",
    )
    assert settings.celery_broker_url.get_secret_value().endswith("/1")
    assert settings.celery_result_backend.get_secret_value().endswith("/2")
    assert "broker-secret" not in settings.celery_broker_display_url
    assert "result-secret" not in settings.celery_result_display_url
    assert "broker-secret" not in repr(settings)
    assert "result-secret" not in repr(settings)


def test_database_dsn_construction_and_credential_masking() -> None:
    settings = make_settings(
        postgres_user="omux",
        postgres_password="s3cr3t:p@ss",
        postgres_host="db.internal",
        redis_url="rediss://:redis-secret@cache.internal:6380/0",
    )
    assert "s3cr3t%3Ap%40ss" in settings.database_dsn.get_secret_value()
    assert "s3cr3t" not in settings.database_display_url
    assert "p@ss" not in settings.database_display_url
    assert "s3cr3t" not in repr(settings)
    assert "s3cr3t" not in str(settings.postgres_password)
    assert "redis-secret" not in settings.redis_display_url
    assert "redis-secret" not in repr(settings)


def test_explicit_database_url_is_valid_and_masked() -> None:
    dsn = "postgresql+psycopg://omux:super-secret@db.internal:5432/omux_agent"
    settings = make_settings(database_url=dsn)
    assert settings.database_dsn.get_secret_value() == dsn
    assert "super-secret" not in settings.database_display_url
    assert "super-secret" not in repr(settings)


def test_empty_database_url_is_treated_as_unset() -> None:
    settings = make_settings(database_url="")
    assert settings.database_url is None
    assert settings.database_dsn.get_secret_value().startswith("postgresql+psycopg://")


def test_supabase_url_derives_issuer_and_jwks_endpoint() -> None:
    settings = make_settings(supabase_url="https://omux.supabase.co/")
    assert settings.supabase_url == "https://omux.supabase.co"
    assert settings.supabase_issuer == "https://omux.supabase.co/auth/v1"
    assert (
        settings.supabase_jwks_url_resolved
        == "https://omux.supabase.co/auth/v1/.well-known/jwks.json"
    )
    assert settings.supabase_jwt_audience == "authenticated"


@pytest.mark.parametrize(
    "url",
    ["http://omux.supabase.co", "ftp://omux.supabase.co", "not-a-url"],
)
def test_invalid_supabase_urls_are_rejected(url: str) -> None:
    with pytest.raises(ValidationError):
        make_settings(supabase_url=url)


def test_production_requires_supabase_url_and_anon_key() -> None:
    tls_urls = {
        "redis_url": "rediss://cache.example.com:6380/0",
        "celery_broker_url": "rediss://cache.example.com:6380/1",
        "celery_result_backend": "rediss://cache.example.com:6380/2",
        "postgres_password": "strong",
    }
    with pytest.raises(ValidationError, match="SUPABASE_URL"):
        make_settings(environment="production", **tls_urls)
    with pytest.raises(ValidationError, match="SUPABASE_ANON_KEY"):
        make_settings(environment="production", supabase_url="https://omux.supabase.co", **tls_urls)
    valid = make_settings(
        environment="production",
        supabase_url="https://omux.supabase.co",
        supabase_anon_key="public-anon-key",
        **tls_urls,
    )
    assert valid.supabase_anon_key is not None
    assert valid.supabase_anon_key.get_secret_value() == "public-anon-key"
