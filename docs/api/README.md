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

Error responses use a consistent envelope: `{"error": {"code": "...", "message": "..."}, "path": "..."}`. Credential-like values are never echoed in responses.

See [Architecture overview](../architecture/overview.md) for the approved communication stack (FastAPI + WebSockets).
