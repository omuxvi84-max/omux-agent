# Backend service

**Planned stack:** Python + FastAPI, SQLAlchemy, Alembic, WebSockets; Redis for cache and Celery broker.

This directory will contain the modular backend application: HTTP routes, WebSocket gateway, domain logic, persistence models/migrations, and task production. It owns the system-of-record boundary with PostgreSQL.

No application code, dependencies, database schemas, or endpoints are implemented in Phase 1, Step 1.
