# omux-agent

OMUX Agent is a multi-platform agent system being built by the Omux VI engineering team. This repository is the single monorepo for all client applications, backend services, workers, shared packages, infrastructure definitions, and documentation.

> **Status: Phase 6 live.** The web console at `https://omux-agent.vercel.app` is wired to the live Supabase Edge Function `chat` gateway (`VITE_API_BASE_URL`), using the existing Edge Function secrets for model and integration providers. It exposes durable memory, tasks, read-only research skills, user-triggered workflows, and human-approved action staging. The Python FastAPI backend (Phases 1–5) is implemented and tested locally but is not deployed; voice streaming and outbound delivery integrations are not enabled, and high-impact actions are never executed autonomously.

## Approved technology direction

| Layer | Technology |
| --- | --- |
| Android client | Kotlin + Jetpack Compose |
| Web client | Next.js + TypeScript |
| Backend API / realtime | Python + FastAPI, WebSockets |
| Relational database | PostgreSQL, accessed via SQLAlchemy, migrated with Alembic |
| Cache & message broker | Redis |
| Background jobs | Celery (task workers + scheduler) |
| Deployment | Docker and cloud infrastructure |

These are architectural decisions for the project; dependencies are intentionally not installed in this step.

## Repository layout

```text
omux-agent/
├── apps/                     # Client applications
│   ├── android/              # Kotlin + Jetpack Compose
│   └── web/                  # Next.js + TypeScript
├── backend/                  # Python + FastAPI service (HTTP + WebSockets)
├── workers/                  # Background processing
│   ├── task_worker/          # Celery task execution
│   └── scheduler/            # Celery periodic scheduling
├── packages/                 # Internal shared packages
│   ├── api-contracts/        # API and realtime contract definitions
│   ├── shared-schemas/       # Cross-cutting validation schemas
│   └── sdk/                  # Client SDK over the API contracts
├── infrastructure/           # Runtime and platform definitions
│   ├── docker/               # Container definitions
│   ├── deployment/           # Cloud deployment configuration
│   └── monitoring/           # Health, logging, and metrics configuration
├── docs/                     # Architecture, API, security, database, development docs
├── scripts/                  # Developer and operational scripts
└── .github/workflows/        # CI/CD automation
```

## Documentation

- [Architecture overview](docs/architecture/overview.md)
- [Development setup](docs/development/setup.md)
- [Development conventions](docs/development/conventions.md)
- [Security principles](docs/security/principles.md)
- [API documentation](docs/api/README.md)
- [Database documentation](docs/database/README.md)

## Configuration

Copy `.env.example` to `.env` when local configuration is needed. Never commit `.env` or any file containing real credentials; see [Security principles](docs/security/principles.md).

## Branching

`main` is the primary development branch. Work is performed on feature branches using conventional commits and merged only through reviewed pull requests. See [Development conventions](docs/development/conventions.md).
