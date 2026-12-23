# Security principles

These principles guide the project as implementation begins. No authentication, authorization, or cryptographic features are implemented in Phase 1, Step 1.

## Secrets and configuration

- **Secrets never enter source control.** Credentials, API keys, signing keys, private certificates, and database passwords live only in environment variables or a dedicated secret manager.
- `.env` and secret-bearing files are excluded via `.gitignore`; `.env.example` contains placeholders only.
- Rotate any credential that is accidentally committed, and purge it from history rather than relying on a later commit to hide it.
- Use environment-based configuration for all environment-specific values; keep `ENVIRONMENT` explicit so local, staging, and production behavior can be distinguished.

## Least privilege and isolation

- Grant each service, worker, and deployment only the database roles, Redis access, and cloud permissions it requires.
- Keep containers minimal and run them as non-root users where supported.
- Separate local development credentials from shared or production credentials.

## Application boundaries (to be implemented in later steps)

- Terminate external traffic over TLS; never expose PostgreSQL or Redis directly to the public internet.
- Validate and bound all external inputs at API and WebSocket boundaries using shared schemas.
- Enforce authentication and authorization on every protected HTTP and WebSocket operation before accessing data.
- Encode authorization checks in the backend and workers, not only in clients.
- Treat Celery task payloads as untrusted input; validate and limit their size and scope.

## Data protection and observability

- Do not log secrets, tokens, personal data, or raw credentials; redact sensitive fields in logs and error reports.
- Keep dependencies up to date and review new dependencies before adoption; avoid unnecessary attack surface.
- Use Alembic migrations reviewed for data safety; avoid destructive schema changes without a rollback plan.

## Review checklist

Before merging, confirm: no secrets in the diff, `.env.example` updated for new configuration keys, input validation and authorization considered for new endpoints or tasks, and logging free of sensitive values.
