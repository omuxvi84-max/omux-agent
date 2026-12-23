# Backend service

Python 3.12+ / FastAPI backend for OMUX Agent. Uses `uv` as the single Python package manager for this directory (declared in `pyproject.toml`).

## Implemented (Phases 1–4: foundation, infrastructure, auth & AI providers)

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
- Provider-independent AI infrastructure (`app/assistant/providers/`): unified `Provider` interface, capability declarations (text/image/audio input), dynamic model registration, adapters for OpenAI-compatible endpoints (OpenAI, Groq, OpenRouter, NVIDIA, Ollama/local), Anthropic Claude, and Google Gemini, normalized errors, capability-aware routing with cross-provider fallback, and provider-reported token usage persisted to `public.model_usage` (`app/assistant/usage.py`). Providers stay disabled until credentials are configured; no provider SDKs required.
- Pytest suite (93 tests) covering config validation, lifecycle, infrastructure clients, JWT verification, GoTrue client behavior, profile isolation, AI provider adapters, fallback routing, usage isolation, endpoints, error handling, and credential non-exposure (`tests/`).

Reserved package boundaries for later steps: `app/assistant/{sessions,tools,permissions,tasks,events}` (agent reasoning, memory, voice, tools, and autonomous execution are not implemented here).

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

### AI provider endpoints

| Method | Path | Auth required | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/ai/providers` | No | Configured providers and aggregate capabilities (no secrets or base URLs) |
| `GET` | `/api/v1/ai/models` | No | Registered models in routing priority order |
| `POST` | `/api/v1/ai/resolve` | Yes | Preview capability-filtered fallback chain |
| `POST` | `/api/v1/ai/complete` | Yes | Direct provider-independent completion with fallback and usage recording |
| `GET` | `/api/v1/ai/usage` | Yes | Caller's own usage records and token totals |

`/api/v1/ai/complete` is a direct provider call, not agent reasoning. Set provider API keys via environment/secrets to enable models; token totals are provider-reported (null when omitted).

### Core agent endpoints

| Method | Path | Auth required | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/agent/capabilities` | Yes | Declared internal capabilities and hard limitations |
| `POST` | `/api/v1/agent/conversations` | Yes | Create a conversation |
| `GET` | `/api/v1/agent/conversations` | Yes | List own conversations |
| `GET` | `/api/v1/agent/conversations/{id}/messages` | Yes | List own messages for a conversation |
| `POST` | `/api/v1/agent/run` | Yes | Run one planned agent turn with persisted task and events |
| `GET` | `/api/v1/agent/tasks/{id}` | Yes | Inspect own task status |

Configuration is read from environment variables and the repository-root `.env` (template: `../.env.example`). Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` (publishable key), and supply the Supabase PostgreSQL DSN/password via environment or secret manager. Never commit credentials or use service-role keys in client-facing code; see [Security principles](../docs/security/principles.md).

## Not implemented yet

Long-term/semantic memory, voice streaming, external tools, approval-gated autonomous actions, and Android clients are deferred to later phases.
