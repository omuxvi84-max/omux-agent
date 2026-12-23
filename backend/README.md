# Backend service

Python 3.12+ / FastAPI backend for OMUX Agent. Uses `uv` as the single Python package manager for this directory (declared in `pyproject.toml`).

## Implemented (Phase 1 — Foundation, infrastructure & Phase 3 authentication)

- Centralized environment-based settings (`app/core/config.py`) using Pydantic Settings with `SecretStr` credential handling and startup validation (including production TLS requirements).
- Structured JSON logging with credential-like field redaction (`app/core/logging.py`).
- Application factory with FastAPI lifespan handling, uniform error envelopes, and the `/api/v1` version prefix (`app/main.py`, `app/api/`).
- SQLAlchemy 2.0 engine/session lifecycle (`app/database/session.py`), declarative metadata base (`app/database/base.py`), and Alembic environment with baseline revision (`alembic/`).
- Redis client wrapper with bounded timeouts and health checks (`app/core/redis.py`).
- Shared Celery application with JSON serialization and a functional `omux.health.ping` task (`app/core/celery.py`).
- Endpoints: `GET /`, `GET /api/v1/health`, `GET /api/v1/health/ready`.
- Readiness checks live PostgreSQL and Redis: `200 ready` when both pass, `503 degraded` when either fails, `503 starting` before lifespan startup completes. Never falsely reports dependencies as healthy.
- Supabase Auth integration (`app/auth/`): JWT verification via JWKS (asymmetric) or HS256 fallback with strict issuer/audience/role/expiry checks, GoTrue REST client using only the publishable anon key, `get_current_user` dependency, profile/audit data access scoped to the authenticated user, and endpoints under `/api/v1/auth`.
- ORM models (`app/database/models.py`) mapped to **existing Supabase tables** (`public.profiles`, `public.audit_logs`); schema ownership remains with the Supabase project's migrations (7 deployed migrations, 23 public tables), so backend Alembic is not authoritative for Supabase-hosted schema.
- Pytest suite (71 tests) covering config validation, lifecycle, infrastructure clients, JWT verification, GoTrue client behavior, profile isolation, endpoints, error handling, and credential non-exposure (`tests/`).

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

### Authentication endpoints

| Method | Path | Auth required | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/auth/health` | No | GoTrue availability (`200 healthy` / `503 unhealthy`) |
| `POST` | `/api/v1/auth/signup` | No | Supabase email/password signup (profile created by DB trigger) |
| `POST` | `/api/v1/auth/token` | No | Email/password sign-in returning Supabase session |
| `POST` | `/api/v1/auth/refresh` | No | Refresh-token rotation |
| `POST` | `/api/v1/auth/signout` | Yes | Revoke current Supabase session |
| `GET` | `/api/v1/auth/me` | Yes | Own profile from `public.profiles` + email from verified JWT |
| `PATCH` | `/api/v1/auth/me` | Yes | Update own `display_name` / `username` |

Configuration is read from environment variables and the repository-root `.env` (template: `../.env.example`). Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` (publishable key), and supply the Supabase PostgreSQL DSN/password via environment or secret manager. Never commit credentials or use service-role keys in client-facing code; see [Security principles](../docs/security/principles.md).

## Not implemented yet

AI provider integrations, agent reasoning, long-term memory, voice, autonomous tool execution, authentication, domain database models/migrations, and client UIs are deferred to their respective steps.
