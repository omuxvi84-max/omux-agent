# Infrastructure

Runtime packaging, cloud deployment, and observability configuration.

| Directory | Purpose |
| --- | --- |
| [docker/](docker/README.md) | Container definitions and local orchestration |
| [deployment/](deployment/README.md) | Cloud deployment manifests and environment configuration |
| [monitoring/](monitoring/README.md) | Health checks, logging, and metrics configuration |

All credentials and environment-specific values come from runtime secrets and environment variables, never from committed files.
