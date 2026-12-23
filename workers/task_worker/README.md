# Celery task worker

**Stack:** Python + Celery, consuming from the configured Redis broker via `app.core.celery.celery_app`.

Start from the repository root:

```bash
PYTHONPATH=backend python -m workers.task_worker.main
```

The shared Celery app registers the baseline `omux.health.ping` task for verifying worker/broker operation. Domain tasks, retries, and idempotency conventions are added in later steps; no autonomous execution is implemented yet.
