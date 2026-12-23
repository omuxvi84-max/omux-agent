# Development setup

## Current state (Phase 6 live)

The root Vite web console is deployed to `https://omux-agent.vercel.app` and wired to the
live Supabase Edge Function `chat` gateway. The Python FastAPI backend and Celery workers are
implemented and covered by local tests; local Docker/PostgreSQL/Redis are unavailable in
this environment, so live backend readiness, online Alembic upgrades, and broker execution
remain unverified. Do not run backend Alembic migrations against the Supabase project.

## Prerequisites

- Git and GitHub access to `yasiminjamu-lgtm/omux-agent`
- Python 3.11+ (with `venv`) for `backend/` and `workers/`; local verification used 3.11.2 with `pip install -e ".[dev]"` in `backend/.venv` (`uv` was not available)
- Node.js 20+ and npm for the root Vite console
- Docker and Docker Compose for local PostgreSQL and Redis (when available)

## Initial repository checkout

```bash
git clone https://github.com/yasiminjamu-lgtm/omux-agent.git
cd omux-agent
git checkout main
git pull origin main
```

`main` is the primary development branch. Create a feature branch for each change; see [Conventions](conventions.md).

## Environment configuration

```bash
cp .env.example .env
```

- `.env` is ignored by Git; `.env.example` is the only committed template.
- Replace `CHANGE_ME` placeholders locally with non-secret development values.
- Never commit real credentials, tokens, keys, or connection strings. See [Security principles](../security/principles.md).

## Local services (planned)

PostgreSQL (SQLAlchemy/Alembic) and Redis (cache, Celery broker and result backend) will be declared under `infrastructure/docker/` for local development. Run migrations through Alembic before starting the API or workers once those components exist.

## Backend foundation

The backend lives in `backend/` and uses **uv** as its single Python package manager (`requires-python = ">=3.12"`). From `backend/`:

```bash
# From the repository root, start local PostgreSQL and Redis
docker compose -f infrastructure/docker/docker-compose.yml up -d

# From backend/, install dependencies, migrate, and serve
uv sync --group dev
uv run alembic upgrade head
uv run uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Start the Celery worker and Beat scheduler from the repository root:

```bash
PYTHONPATH=backend python -m workers.task_worker.main
PYTHONPATH=backend python -m workers.scheduler.main
```

Quality checks (from `backend/`):

```bash
uv run python -m compileall -q app tests ../workers/task_worker/main.py ../workers/scheduler/main.py
uv run pytest
uv run ruff check .
uv run ruff format --check .
```

### Supabase wiring

The existing Supabase project `omux-ai` (`SUPABASE_URL` in `.env.example`) provides Auth (GoTrue) and PostgreSQL. Configure via environment/secrets:

- `SUPABASE_URL` (public project URL) and `SUPABASE_ANON_KEY` (publishable key) for GoTrue signup/sign-in/refresh.
- `SUPABASE_JWT_SECRET` only if the project issues HS256 tokens; otherwise asymmetric tokens are verified against the JWKS endpoint derived from `SUPABASE_URL`.
- PostgreSQL connection via `DATABASE_URL` or `POSTGRES_*` with the Supabase database password injected from secrets (SQLAlchemy connects with `sslmode=require`).

Do not run backend Alembic migrations against Supabase; its migrations are managed by the Supabase project.

### AI provider configuration

Provider keys are injected via environment/secrets (see `.env.example`); providers remain disabled until their key (or `OLLAMA_BASE_URL` for local models) is set. `AI_FALLBACK_ENABLED=true` enables cross-provider failover on retryable provider errors; `AI_REQUEST_TIMEOUT` bounds each upstream call. No provider API keys appear in `/api/v1/ai/*` responses or structured logs.

Settings are loaded from environment variables and the repository-root `.env`; see `.env.example` for supported keys. `/api/v1/health/ready` reports the live state of PostgreSQL and Redis rather than assuming availability; `/api/v1/auth/health` reports GoTrue availability.

## Verification

```bash
# Backend checks (from backend/)
.venv/bin/python -m pytest -q
.venv/bin/python -m compileall -q app tests ../workers/task_worker/main.py ../workers/scheduler/main.py
.venv/bin/ruff check . && .venv/bin/ruff format --check .

# Web console checks (from the repository root)
npm install --no-audit --no-fund
npm run build
```

The live web console requires `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and
`VITE_API_BASE_URL` (the Supabase Edge Function base URL) in Vercel. Provider credentials
live in Supabase Edge Function secrets and are never sent to the browser.
