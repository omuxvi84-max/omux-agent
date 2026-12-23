# Celery scheduler

**Planned stack:** Python + Celery Beat (Redis or durable schedule store).

This directory will contain periodic task definitions and the scheduler entrypoint that enqueues work for `workers/task_worker`.

No schedules, tasks, or dependencies are implemented in Phase 1, Step 1.
