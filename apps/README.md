# Client applications

User-facing clients live here, separated from backend services and shared packages.

| Directory | Stack |
| --- | --- |
| [android/](android/README.md) | Kotlin + Jetpack Compose |
| [web/](web/README.md) | Next.js + TypeScript |

Clients communicate with the backend over HTTP and WebSockets using contracts from `packages/api-contracts` and the client SDK in `packages/sdk`. Clients must not import backend code or connect directly to PostgreSQL or Redis.
