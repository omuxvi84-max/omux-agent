# Database documentation

This directory will hold data modeling, migration, and caching conventions for OMUX Agent.

Approved direction:
- **PostgreSQL** is the system of record, accessed from `backend/` and authorized `workers/` via **SQLAlchemy**.
- Schema changes are versioned and applied with **Alembic** migrations; migrations are reviewed like code and checked in before deployment.
- **Redis** provides caching, short-lived coordination, and the Celery broker/result backend; it is not the durable source of truth.
- Connection settings are supplied through environment variables (see `.env.example`), with credentials kept outside source control.

No database schemas, models, or migrations exist in Phase 1, Step 1.
