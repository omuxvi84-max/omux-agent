# Shared packages

Internal packages shared across applications, backend, and workers.

| Package | Purpose |
| --- | --- |
| [api-contracts/](api-contracts/README.md) | Versioned HTTP and WebSocket contract definitions |
| [shared-schemas/](shared-schemas/README.md) | Cross-cutting validation schemas and shared primitives |
| [sdk/](sdk/README.md) | Typed client library built on the API contracts |

Packages must not depend on `apps/`, `backend/`, or `workers/`, and must avoid circular dependencies. See [Architecture overview](../docs/architecture/overview.md).
