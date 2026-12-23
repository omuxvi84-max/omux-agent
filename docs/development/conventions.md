# Development conventions

## Branching and Git workflow

- `main` is the primary development branch and should remain in a deployable state.
- Create a short-lived feature branch from `main` for each logical change (for example `phase-1/step-2-api-contracts`).
- Do not force-push, and do not merge directly into `main` without review and authorization.
- Use [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`, `ci:`, `build:`, `perf:`. Add a scope when useful, e.g. `docs(architecture): record monorepo boundaries`.
- Keep commits focused and include a clear rationale for architectural changes.

## Code style (planned)

| Area | Convention |
| --- | --- |
| Kotlin / Compose | Follow official Kotlin coding conventions; keep UI composables stateless where practical and isolate platform/network effects |
| TypeScript / Next.js | Strict TypeScript; prefer explicit types at module boundaries; keep UI components presentational and data access behind typed clients |
| Python / FastAPI / Celery | PEP 8, type annotations on public interfaces, async I/O where appropriate, clear separation of API, domain, and persistence layers |

Formal linters and formatters will be added alongside the first implementation in each stack — not in Step 1.

## Naming and structure

- Use kebab-case for repository directories and file names outside language-specific conventions.
- Keep module boundaries explicit; avoid cross-imports that violate the dependency direction in [Architecture overview](../architecture/overview.md).
- Co-locate tests with their component when a component is introduced.
- Document public interfaces in `packages/api-contracts` and `docs/api` before clients depend on them.

## Configuration and secrets

- Read configuration from environment variables; provide new keys in `.env.example` with safe placeholder values and a comment.
- Never commit `.env`, keys, certificates, or credentials. See [Security principles](../security/principles.md).
- Do not hardcode hostnames, ports, or credentials in source, scripts, or workflows.

## Scope discipline

- Avoid adding dependencies without a clear, documented reason.
- Avoid introducing separate microservices unless an architectural decision justifies them.
- Keep each phase step focused on its stated deliverables; do not implement future-phase features early.
