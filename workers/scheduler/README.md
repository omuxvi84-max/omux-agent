# Celery scheduler

**Stack:** Python + Celery Beat (`app.core.celery.celery_app`).

Start from the repository root:

```bash
PYTHONPATH=backend python -m workers.scheduler.main
```

Beat schedule state is stored outside the repository by default (`CELERY_BEAT_SCHEDULE_FILE`, default `/tmp/omux-celerybeat-schedule`). No periodic domain schedules or autonomous tasks are configured yet; those are added with the automation engine in a later step.
