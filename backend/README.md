# Backend service

Python 3.12+ / FastAPI backend for OMUX Agent. Uses `uv` as the single Python package manager for this directory (declared in `pyproject.toml`).

## Implemented (Phase 1 — Backend foundation & infrastructure)

- Centralized environment-based settings (`app/core/config.py`) using Pydantic Settings with `SecretStr` credential handling and startup validation (including production TLS requirements).
- Structured JSON logging with credential-like field redaction (`app/core/logging.py`).
- Application factory with FastAPI lifespan handling, uniform error envelopes, and the `/api/v1` version prefix (`app/main.py`, `app/api/`).
- SQLAlchemy 2.0 engine/session lifecycle (`app/database/session.py`), declarative metadata base (`app/database/base.py`), and Alembic environment with baseline revision (`alembic/`).
- Redis client wrapper with bounded timeouts and health checks (`app/core/redis.py`).
- Shared Celery application with JSON serialization and a functional `omux.health.ping` task (`app/core/celery.py`).
- Endpoints: `GET /`, `GET /api/v1/health`, `GET /api/v1/health/ready`.
- Readiness checks live PostgreSQL and Redis: `200 ready` when both pass, `503 degraded` when either fails, `503 starting` before lifespan startup completes. Never falsely reports dependencies as healthy.
- Pytest suite (37 tests) covering config validation, lifecycle, infrastructure clients, endpoints, error handling, and credential non-exposure (`tests/`).

Reserved package boundaries for later steps: `app/assistant/{sessions,providers,tools,permissions,tasks,events}`.

## Local development

From the repository root, start local dependencies:

```bash
docker compose -f infrastructure/docker/docker-compose.yml up -d
```

From `backend/`:

```bash
uv sync --group dev
uv run alembic upgrade head
uv run uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Start Celery workers from the repository root (they share `backend/app.core.celery`):

```bash
PYTHONPATH=backend python -m workers.task_worker.main
PYTHONPATH=backend python -m workers.scheduler.main
```

Quality checks:

```bash
uv run python -m compileall -q app tests ../workers/task_worker/main.py ../workers/scheduler/main.py
uv run pytest
uv run ruff check .
uv run ruff format --check .
```

Configuration is read from environment variables and the repository-root `.env` (template: `../.env.example`). Credentials must never be committed; see [Security principles](../docs/security/principles.md).

## Not implemented yet

AI provider integrations, agent reasoning, long-term memory, voice, autonomous tool execution, authentication, domain database models/migrations, and client UIs are deferred to their respective steps.
