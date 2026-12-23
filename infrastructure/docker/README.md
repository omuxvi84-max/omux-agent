# Docker definitions

## Implemented

- `docker-compose.yml` defines local development dependencies: PostgreSQL 16 and Redis 7, each with healthchecks and named volumes. Local defaults are non-secret values overridable via environment variables.

```bash
docker compose -f infrastructure/docker/docker-compose.yml up -d
```

Production uses managed infrastructure and injected secrets rather than these local defaults.

## Planned

Dockerfiles for `backend`, `workers/task_worker`, `workers/scheduler`, and clients will be added with deployment configuration in later steps. Images should be minimal, run as non-root where practical, and receive configuration via environment variables.
