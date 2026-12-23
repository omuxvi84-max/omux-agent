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

Error responses use a consistent envelope: `{"error": {"code": "...", "message": "..."}, "path": "..."}`. Credential-like values are never echoed in responses.

See [Architecture overview](../architecture/overview.md) for the approved communication stack (FastAPI + WebSockets).
