# Database and cache documentation

## Approved direction and current implementation

- **PostgreSQL** is the system of record, accessed via **SQLAlchemy 2.0** (`backend/app/database/session.py`). `Database` owns the engine and session factory, exposes `check_health()` (lightweight `SELECT 1`, returns `False` instead of raising on failure), and `dispose()` on shutdown. `get_session` is the FastAPI request-scoped session dependency.
- **Alembic** manages schema history (`backend/alembic/`). The URL is built at runtime from validated `Settings` (never stored in `alembic.ini`). Revision `0001_baseline` initializes version tracking only; no domain tables exist yet.
- **Redis** provides caching and the Celery broker/result backend (`backend/app/core/redis.py`). The client uses bounded connect/socket timeouts and a non-raising `check_health()` via `PING`.
- **Celery** (`backend/app/core/celery.py`) provides the shared app for `workers/task_worker` and `workers/scheduler`, with JSON serialization and the baseline `omux.health.ping` task.
- Local development services are declared in `infrastructure/docker/docker-compose.yml`.

## Conventions

- All credentials come from environment variables (`.env.example`), stored as `SecretStr` in settings; logs use masked display URLs.
- Production requires database credentials and TLS (`rediss://`) for Redis, Celery broker, and result backend.
- Domain models inherit from `backend/app/database/base.py::Base` so Alembic autogeneration can detect them; schema changes require reviewed migrations before deployment.

## Readiness semantics

`/api/v1/health/ready` checks PostgreSQL and Redis live and distinguishes startup state from dependency state: `200 ready` (both healthy), `503 degraded` (one or more unavailable), `503 starting` (before lifespan startup). `/api/v1/health` remains liveness-only.
