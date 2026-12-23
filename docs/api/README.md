# API documentation

This directory will hold the HTTP and WebSocket interface specifications for OMUX Agent.

Planned contents:
- REST endpoint reference (request/response models, status codes, error envelope)
- WebSocket connection lifecycle, message envelopes, and event types
- Versioning and backward-compatibility policy

Source-of-truth contract definitions belong in `packages/api-contracts`; keep this documentation synchronized with them. No endpoints or contracts are defined in Phase 1, Step 1.

See [Architecture overview](../architecture/overview.md) for the approved communication stack (FastAPI + WebSockets).
