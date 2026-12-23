# Backend service

Python 3.12+ / FastAPI backend for OMUX Agent. Uses `uv` as the single Python package manager for this directory (declared in `pyproject.toml`).

## Implemented foundation (Phase 1 — Backend foundation)

- Centralized environment-based settings (`app/core/config.py`) using Pydantic Settings with `SecretStr` credential handling and startup validation.
- Structured JSON logging with credential-like field redaction (`app/core/logging.py`).
- Application factory with FastAPI lifespan handling, uniform error envelopes, and the `/api/v1` version prefix (`app/main.py`, `app/api/`).
- Endpoints: `GET /`, `GET /api/v1/health`, `GET /api/v1/health/ready`.
- Readiness distinguishes application startup from dependency readiness: PostgreSQL and Redis are explicitly reported as `not_integrated` because no connections are attempted.
- Pytest suite covering config validation, lifecycle, endpoints, response schemas, error handling, and credential non-exposure (`tests/`).

Reserved package boundaries for later steps: `app/assistant/{sessions,providers,tools,permissions,tasks,events}` and `app/database`.

## Local development

Run commands from `backend/`:

```bash
uv sync --group dev
uv run uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Quality checks:

```bash
uv run python -m compileall -q app tests
uv run pytest
uv run ruff check .
uv run ruff format --check .
```

Configuration is read from environment variables and the repository-root `.env` (template: `../.env.example`). Credentials must never be committed; see [Security principles](../docs/security/principles.md).

## Not implemented yet

AI provider integrations, agent reasoning, long-term memory, voice, autonomous tool execution, authentication, database models/migrations, and client UIs are deferred to their respective steps.
