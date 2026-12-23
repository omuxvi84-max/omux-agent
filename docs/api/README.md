# API documentation

This directory will hold the HTTP and WebSocket interface specifications for OMUX Agent.

Planned contents:
- REST endpoint reference (request/response models, status codes, error envelope)
- WebSocket connection lifecycle, message envelopes, and event types
- Versioning and backward-compatibility policy

Source-of-truth contract definitions belong in `packages/api-contracts`; keep this documentation synchronized with them. ## Implemented in the backend foundation

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/` | Basic service information (`name`, `environment`, `api_version`, `api_prefix`, `status`) |
| `GET` | `/api/v1/health` | Liveness (`status`, `name`, `environment`, `api_version`, `timestamp`) |
| `GET` | `/api/v1/health/ready` | Startup (`startup_complete`) and live PostgreSQL/Redis state (`dependencies`): `200 ready`, `503 degraded`, or `503 starting` |

### Authentication (`/api/v1/auth`, Supabase Auth)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/auth/health` | GoTrue availability (`200 healthy` / `503 unhealthy`) |
| `POST` | `/api/v1/auth/signup` | Email/password registration via GoTrue; returns session or confirmation status |
| `POST` | `/api/v1/auth/token` | Password grant returning Supabase access/refresh tokens |
| `POST` | `/api/v1/auth/refresh` | Refresh-token rotation |
| `POST` | `/api/v1/auth/signout` | Revoke current session (requires `Authorization: Bearer <supabase_access_token>`) |
| `GET` | `/api/v1/auth/me` | Authenticated user's `public.profiles` row and email |
| `PATCH` | `/api/v1/auth/me` | Update own `display_name` / `username` |

Protected routes verify Supabase JWT signature (JWKS, with optional HS256 fallback), issuer, audience (`authenticated`), expiry, and `role == "authenticated"`, then scope all database access to `sub`.

### AI provider infrastructure (`/api/v1/ai`)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/ai/providers` | No | Configured provider names and aggregate capabilities (no credentials/base URLs) |
| `GET` | `/api/v1/ai/models` | No | Registered models with capabilities, ordered by routing priority |
| `POST` | `/api/v1/ai/resolve` | Yes | Preview the ordered fallback chain for required capabilities / preferred model |
| `POST` | `/api/v1/ai/complete` | Yes | Direct completion with capability filtering, fallback, and usage recording |
| `GET` | `/api/v1/ai/usage` | Yes | Caller's own usage records and reported token totals |

Provider errors map to `400` (unsupported capability / unknown model), `429` (provider rate limit), or `502` (provider auth/unavailable/all failed) without exposing internal provider details or keys.

### Core agent runtime (`/api/v1/agent`)

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/agent/capabilities` | Yes | Declared capabilities (`converse`, `plan`, `clarify`) and hard limitations |
| `POST` | `/api/v1/agent/conversations` | Yes | Create a user-scoped conversation |
| `GET` | `/api/v1/agent/conversations` | Yes | List caller's conversations ordered by last activity |
| `GET` | `/api/v1/agent/conversations/{id}/messages` | Yes | Read caller's messages for a conversation (`404` if not owned) |
| `POST` | `/api/v1/agent/run` | Yes | Plan, execute, and persist one agent turn via configured providers |
| `GET` | `/api/v1/agent/tasks/{id}` | Yes | Read caller's task status (`404` if not owned) |

`/api/v1/agent/run` returns `conversation_id`, `task_id`, `status` (`completed`, `needs_clarification`, `partial`), `content`, `clarification_question`, `steps`, `provider`, `model`, and `fallbacks_used`. Provider failures persist a `failed` task and return `502 provider_failure` with a sanitized message. Unsupported capabilities are blocked with an explicit notice; no external actions are executed.

Error responses use a consistent envelope: `{"error": {"code": "...", "message": "..."}, "path": "..."}`. Credential-like values are never echoed in responses.

See [Architecture overview](../architecture/overview.md) for the approved communication stack (FastAPI + WebSockets).
