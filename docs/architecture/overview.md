# Architecture overview

## Purpose and scope

OMUX Agent is a multi-platform system with Android and web clients, a Python backend serving HTTP and WebSocket traffic, PostgreSQL as the durable store, Redis for caching and message brokering, and Celery workers for background work. This document records the approved technology direction and structural boundaries established in Phase 1, Step 1.

This step delivers repository structure and documentation only. No runtime components, dependencies, schemas, endpoints, screens, or autonomous execution logic are implemented.

## Approved technology decisions

| Concern | Decision | Rationale |
| --- | --- | --- |
| Android client | Kotlin + Jetpack Compose | Native Android UI with a modern declarative toolkit |
| Web client | Next.js + TypeScript | Type-safe React application with integrated routing and server capabilities |
| Backend | Python + FastAPI | Async-capable HTTP and WebSocket APIs with typed Python interfaces |
| Persistence | PostgreSQL via SQLAlchemy; Alembic migrations | Relational integrity, mature tooling, explicit versioned schema changes |
| Cache & broker | Redis | Low-latency caching and a simple broker for background jobs and realtime fan-out |
| Realtime | WebSockets | Bidirectional low-latency communication between clients and backend |
| Background jobs | Celery (task workers + scheduler) | Distributed task execution and periodic scheduling sharing Python tooling with the backend |
| Deployment | Docker + cloud infrastructure | Reproducible runtime packaging and environment-promotable deployments |

## Monorepo boundaries

```text
apps/          Client applications only; no business logic or direct database access.
backend/       System-of-record API and WebSocket gateway; owns persistence and authorization boundary.
workers/       Asynchronous execution (task_worker) and periodic triggers (scheduler).
packages/      Shared, versioned contracts and helpers consumed across applications.
infrastructure/ Container, deployment, and monitoring definitions.
docs/          Architecture, API, security, database, and development documentation.
scripts/       Repository-level developer and operational automation.
```

### Dependency direction

- Clients (`apps/*`) depend on `packages/api-contracts` and `packages/sdk`, never on `backend` internals or the database.
- `backend` and `workers/*` depend on `packages/shared-schemas` and `packages/api-contracts` for shared definitions.
- `packages/*` must not depend on `apps/*`, `backend`, or `workers/*`, and must avoid circular dependencies among themselves.
- All persistent writes go through the backend or an authorized worker; shared libraries do not open their own database connections.

### Avoiding unnecessary microservices

The backend is a single modular FastAPI application rather than a set of per-feature services. Separate deployable units are limited to the API/WebSocket process, Celery task workers, and the scheduler, because they have different scaling and lifecycle requirements while sharing the same database and domain model. New services require a documented architectural decision.

## Intended data and communication flow (future)

1. Clients authenticate and communicate with the backend over HTTPS and WebSockets.
2. The backend validates requests, persists state in PostgreSQL through SQLAlchemy, and uses Redis for caching and short-lived coordination.
3. Long-running or deferred work is enqueued to Redis via Celery; `workers/task_worker` executes it and `workers/scheduler` publishes periodic tasks.
4. Realtime updates are delivered to clients over WebSockets.

The details of authentication, contracts, schemas, and execution semantics are deferred to later steps.

## Architectural decision records

Decisions are recorded here in brief; significant future choices should be appended as numbered entries with context, decision, and consequences.

- **ADR-001 — Single monorepo:** All applications, backend, workers, packages, infrastructure, and docs live in one repository to keep shared contracts and reviews atomic.
- **ADR-002 — Modular monolith backend with separate workers:** One FastAPI service plus Celery workers/scheduler avoids premature service splitting while allowing independent scaling of async jobs.
- **ADR-003 — Environment-based configuration:** All environment-specific values come from environment variables (template in `.env.example`), keeping secrets out of source control.
- **ADR-004 — Contract-first shared packages:** `api-contracts`, `shared-schemas`, and `sdk` centralize interface definitions so clients and server evolve together.
- **ADR-005 — Truthful dependency readiness:** `/api/v1/health/ready` performs live PostgreSQL (`SELECT 1`) and Redis (`PING`) checks and distinguishes startup state from dependency health; readiness never reports a dependency as healthy without a successful check, and infrastructure failures do not prevent liveness.
- **ADR-006 — Supabase Auth and schema ownership:** The existing `omux-ai` Supabase project owns GoTrue authentication and PostgreSQL schema/migrations (7 deployed migrations, 23 public tables, `profiles` creation triggers). The FastAPI backend verifies Supabase access tokens, calls GoTrue with the publishable key, and maps existing tables via SQLAlchemy without defining competing user tables or backend-authoritative migrations.
- **ADR-007 — Provider-independent AI infrastructure:** All model providers implement one `Provider` protocol with declared capabilities and normalized errors; `ProviderRegistry` supports dynamic model registration, and `ModelRouter` performs capability-aware selection with cross-provider fallback (skipping rate-limited or misauthenticated providers). Adapters use `httpx` with header-based auth (no keys in URLs or logs), no provider SDKs, and provider-reported token usage recorded per user in `public.model_usage`. Core agent reasoning is not coupled to any provider and remains a later phase.
- **ADR-008 — Bounded, honest core agent runtime (Phase 5):** `AgentPlanner` obtains a structured, validated plan (or honest direct-response fallback) over `ModelRouter`; `AgentExecutor` executes only declared internal capabilities (`converse`, `plan`, `clarify`), blocks unsupported capabilities with an explicit notice instead of pretending to act, and returns clarification requests without fabricating answers. `AgentRuntime` persists turns in existing Supabase tables (`conversations`, `messages`, `tasks`, `agent_events`) with `user_id` isolation on every read, bounded recent history, and sanitized `provider_failure` errors. This backend runtime is implemented and tested locally but is not yet deployed.
- **ADR-009 — Live Supabase Edge Function gateway (Phase 6):** The deployed Vite console uses `VITE_API_BASE_URL=https://cfqztbkcjmvrainaxgrn.supabase.co/functions/v1` to call the live `chat` Edge Function with the user's Supabase access token. Model provider credentials (`OMUX_LLM_*`, `GROQ/GEMINI/NVIDIA/OPENROUTER_API_KEY`) and read-only research integration keys stay in Supabase Edge Function secrets; the browser receives only the publishable anon key. The Edge Function streams SSE events (`ready`, `tool`, `delta`, `done`, `error`), runs reviewed tools (memory, tasks, read-only skills, user-triggered workflows), and only stages high-impact actions into `approvals` for human review. Approving records the human decision; outbound delivery and voice streaming are not enabled.

## Non-goals

Autonomous high-impact actions, outbound email/webhook delivery from approvals, voice streaming, and Android screens are out of scope until explicitly implemented and declared.
