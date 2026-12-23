"""Centralized, environment-based configuration for the OMUX Agent backend."""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import ParseResult, quote_plus, urlparse

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]
ROOT_ENV_FILE = REPO_ROOT / ".env"

Environment = Literal["local", "development", "staging", "production", "test"]
LOG_LEVELS = frozenset({"CRITICAL", "ERROR", "WARNING", "INFO", "DEBUG"})
POSTGRES_SCHEMES = frozenset({"postgresql", "postgresql+psycopg", "postgresql+asyncpg"})
REDIS_SCHEMES = frozenset({"redis", "rediss"})
API_VERSION_PATTERN = re.compile(r"^v[1-9]\d*$")


def _masked_url(parsed: ParseResult) -> str:
    """Render a URL with its password replaced by a fixed mask."""
    user = parsed.username or "***"
    port = f":{parsed.port}" if parsed.port else ""
    return f"{parsed.scheme}://{user}:***@{parsed.hostname}{port}{parsed.path}"


def mask_secret_url(value: SecretStr) -> str:
    """Return a credential-masked representation of a secret URL for logs."""
    return _masked_url(urlparse(value.get_secret_value()))


class Settings(BaseSettings):
    """Validated application settings sourced from the environment and repo-root .env.

    Credential-bearing values use ``SecretStr`` so they cannot be printed or serialized
    accidentally. Environment variables always take precedence over the .env file.
    """

    model_config = SettingsConfigDict(
        env_file=str(ROOT_ENV_FILE),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = Field(default="omux-agent", min_length=1)
    environment: Environment = "local"
    debug: bool = False
    api_host: str = Field(default="0.0.0.0", min_length=1)
    api_port: int = Field(default=8000, ge=1, le=65535)
    api_version: str = Field(default="v1")
    api_root_path: str = ""
    log_level: str = "INFO"

    # PostgreSQL: DATABASE_URL optionally overrides the structured connection fields.
    database_url: SecretStr | None = None
    postgres_host: str = Field(default="localhost", min_length=1)
    postgres_port: int = Field(default=5432, ge=1, le=65535)
    postgres_db: str = Field(default="omux_agent", min_length=1)
    postgres_user: str = Field(default="omux", min_length=1)
    postgres_password: SecretStr = Field(default_factory=lambda: SecretStr(""))

    # Redis cache and Celery broker/result backend.
    redis_url: SecretStr = Field(default_factory=lambda: SecretStr("redis://localhost:6379/0"))
    celery_broker_url: SecretStr = Field(
        default_factory=lambda: SecretStr("redis://localhost:6379/1")
    )
    celery_result_backend: SecretStr = Field(
        default_factory=lambda: SecretStr("redis://localhost:6379/2")
    )

    # Supabase project (public URL; keys supplied via environment, never committed).
    supabase_url: str = ""
    supabase_anon_key: SecretStr | None = None
    supabase_jwt_secret: SecretStr | None = None
    supabase_jwks_url: str | None = None
    supabase_jwt_audience: str = Field(default="authenticated", min_length=1)
    supabase_auth_timeout: float = Field(default=5.0, gt=0, le=30)

    # AI providers: keys injected from secrets; providers stay disabled until configured.
    openai_api_key: SecretStr | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    anthropic_api_key: SecretStr | None = None
    anthropic_base_url: str = "https://api.anthropic.com/v1"
    gemini_api_key: SecretStr | None = None
    gemini_base_url: str = "https://generativelanguage.googleapis.com/v1beta"
    ollama_base_url: str = ""
    ai_request_timeout: float = Field(default=30.0, gt=0, le=120)
    ai_fallback_enabled: bool = True

    @field_validator("api_version")
    @classmethod
    def validate_api_version(cls, value: str) -> str:
        normalized = value.strip().lower()
        if not API_VERSION_PATTERN.match(normalized):
            raise ValueError("API_VERSION must look like 'v1', 'v2', etc.")
        return normalized

    @field_validator("log_level")
    @classmethod
    def validate_log_level(cls, value: str) -> str:
        normalized = value.strip().upper()
        if normalized not in LOG_LEVELS:
            raise ValueError(f"LOG_LEVEL must be one of: {', '.join(sorted(LOG_LEVELS))}")
        return normalized

    @field_validator("database_url", mode="before")
    @classmethod
    def normalize_database_url(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None:
            return None
        parsed = urlparse(value.get_secret_value())
        if parsed.scheme not in POSTGRES_SCHEMES or not parsed.hostname:
            raise ValueError("DATABASE_URL must be a postgresql:// (or postgresql+psycopg://) URL")
        return value

    @field_validator("redis_url", "celery_broker_url", "celery_result_backend")
    @classmethod
    def validate_redis_urls(cls, value: SecretStr) -> SecretStr:
        parsed = urlparse(value.get_secret_value())
        if parsed.scheme not in REDIS_SCHEMES or not parsed.hostname:
            raise ValueError("Redis URLs must use redis:// or rediss:// with a hostname")
        return value

    @field_validator(
        "supabase_url",
        "supabase_jwks_url",
        "openai_base_url",
        "anthropic_base_url",
        "gemini_base_url",
        "ollama_base_url",
    )
    @classmethod
    def validate_service_urls(cls, value: str | None) -> str | None:
        if not value:
            return value
        normalized = value.strip().rstrip("/")
        parsed = urlparse(normalized)
        local_http = parsed.hostname in {"localhost", "127.0.0.1"}
        if parsed.scheme not in {"https", "http"} or not parsed.hostname:
            raise ValueError("Service URLs must be valid http(s) URLs")
        if parsed.scheme == "http" and not local_http:
            raise ValueError("Service URLs must use https outside localhost")
        return normalized

    @model_validator(mode="after")
    def validate_environment_requirements(self) -> Settings:
        if self.environment == "production":
            if not self.supabase_url:
                raise ValueError("SUPABASE_URL must be configured in production")
            if self.supabase_anon_key is None:
                raise ValueError("SUPABASE_ANON_KEY must be configured in production")
            if self.debug:
                raise ValueError("DEBUG must be false in production")
            if self.database_url is None and not self.postgres_password.get_secret_value():
                raise ValueError("Database credentials must be configured in production")
            for name, value in (
                ("REDIS_URL", self.redis_url),
                ("CELERY_BROKER_URL", self.celery_broker_url),
                ("CELERY_RESULT_BACKEND", self.celery_result_backend),
            ):
                if value.get_secret_value().startswith("redis://"):
                    raise ValueError(f"{name} must use TLS (rediss://) in production")
        return self

    @property
    def api_prefix(self) -> str:
        """Versioned API prefix, e.g. ``/api/v1``."""
        return f"/api/{self.api_version}"

    @property
    def database_dsn(self) -> SecretStr:
        """Constructed PostgreSQL DSN; callers must not log its value."""
        if self.database_url is not None:
            return self.database_url
        user = quote_plus(self.postgres_user)
        password = quote_plus(self.postgres_password.get_secret_value())
        return SecretStr(
            f"postgresql+psycopg://{user}:{password}@{self.postgres_host}:"
            f"{self.postgres_port}/{self.postgres_db}"
        )

    @property
    def database_display_url(self) -> str:
        """Credential-masked PostgreSQL endpoint safe for diagnostics and logs."""
        if self.database_url is not None:
            return mask_secret_url(self.database_url)
        return (
            f"postgresql+psycopg://{self.postgres_user}:***@"
            f"{self.postgres_host}:{self.postgres_port}/{self.postgres_db}"
        )

    @property
    def redis_display_url(self) -> str:
        """Credential-masked Redis endpoint safe for diagnostics and logs."""
        return mask_secret_url(self.redis_url)

    @property
    def celery_broker_display_url(self) -> str:
        """Credential-masked Celery broker endpoint safe for diagnostics and logs."""
        return mask_secret_url(self.celery_broker_url)

    @property
    def celery_result_display_url(self) -> str:
        """Credential-masked Celery result backend endpoint safe for diagnostics and logs."""
        return mask_secret_url(self.celery_result_backend)

    @property
    def supabase_issuer(self) -> str | None:
        """Expected JWT issuer for the configured Supabase Auth project."""
        return f"{self.supabase_url}/auth/v1" if self.supabase_url else None

    @property
    def supabase_jwks_url_resolved(self) -> str | None:
        """JWKS endpoint from explicit config or derived from SUPABASE_URL."""
        if self.supabase_jwks_url:
            return self.supabase_jwks_url
        return f"{self.supabase_url}/auth/v1/.well-known/jwks.json" if self.supabase_url else None


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return validated settings, loading configuration once per process."""
    return Settings()
