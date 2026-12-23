# Background workers

Asynchronous processing is separated into two deployable units sharing Python tooling and domain libraries with `backend/`.

| Directory | Responsibility |
| --- | --- |
| [task_worker/](task_worker/README.md) | Execute Celery tasks from the Redis broker |
| [scheduler/](scheduler/README.md) | Publish periodic Celery tasks on a schedule |

Both entrypoints import the shared `app.core.celery.celery_app` configured from validated backend settings (broker, result backend, JSON serialization, UTC). Workers consume validated task payloads and persist results through approved data-access boundaries. See [Architecture overview](../docs/architecture/overview.md).
