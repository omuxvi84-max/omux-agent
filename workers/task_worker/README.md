# Celery task worker

**Planned stack:** Python + Celery, consuming from Redis.

This directory will contain the worker entrypoint, task registrations, retry/idempotency conventions, and worker-specific configuration. Long-running and deferred operations are executed here rather than inside API request handlers.

No tasks, dependencies, or execution logic are implemented in Phase 1, Step 1.
