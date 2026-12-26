# Staging deployment and remote validation plan

**Status: staging schema/database RLS SQL checks and local checks pass. Staging `muxi`, `muxi-speech`, and `muxi-jobs` are deployed as v1 ACTIVE functions; the real `muxi/health` request succeeds. Real Auth HTTP, protected gateway flows, storage HTTP, scheduled jobs, and remote worker execution remain untested or blocked pending email delivery, worker configuration, and runtime verification.**

## Confirmed starting point

- Work remains on the assigned branch `arena/c4768ad3-omux-agent`. The existing
  worker/gateway implementation is included in the validated artifact work;
  unrelated production configuration is not changed.
- The current local run passed **type checking, 116 tests in 14 files, the
  frontend build, and gateway bundling**. The bundle reproduced 146006
  unminified and 101320 minified characters. SHA-256:
  - `deploy/muxi.gateway.ts`: `4a362c726b2dd656fd24e333d799684fbbe28176ff1c5f5ed766b60e0edbb153`
  - `deploy/muxi.min.js`: `6d59e44f44cf226e9328f7cdd63db67506a7c2222d22e79e9070ab7ae81c7339`
- Supabase exposes the existing `omux-ai` project and the separately created
  `omux-staging` project. The existing project's deployed `muxi` function is
  v46 and still loads old commit-pinned bundles. No production function,
  migration, secret, device, or configuration was changed.
- `omux-staging` has ref `quhzyqmykoojgornkkfk`, is `ACTIVE_HEALTHY`, and uses
  the free plan in `eu-west-1`. The authorized schema-only clone is applied:
  32 public tables (31 baseline tables plus `worker_registrations`), 65 public
  RLS policies, 16 application triggers, and three storage buckets. No
  production application rows or storage objects were copied.
- Baseline catalog verification matched all 235 baseline columns (hash
  `def1390dcc4c7e5c2c688208cae76e87`) and all constraints (hash
  `b8a77cb69b29060ee5e6d64809629a9b`). `messages.seq` is
  `GENERATED ALWAYS AS IDENTITY`; non-worker routine hashes match except the
  intentionally worker-updated `resolve_approval`.
- The worker approval and registry migrations are applied. Sensitive tables
  (`worker_registrations`, `audit_logs`, rate limits, and Google connection
  tables) have no client policies or client grants; worker registration and
  lease RPCs are service-role-only. Hosted function and secret state is
  recorded in the deployment evidence below.
- The Release workflow builds Pages and an APK only; it does not deploy the
  gateway or a Linux worker.
- Project health reports auth, database, REST, and storage as active/healthy,
  but realtime metadata currently reports `db_connected=false` and
  `replication_connected=false`. Realtime/subscriptions were not tested and
  must be verified before relying on them.

## Staging settings and local connection

The ignored local file `.env.staging` contains the staging project URL,
publishable/anon key, and gateway URL. The tracked template is
`deploy/staging.env.example`; it contains placeholders only. Do not commit
`.env.staging`, and never put a service-role key or worker secret in a Vite
`VITE_` variable or frontend bundle.

For a local frontend using the staging mode environment:

```bash
npm run dev -- --mode staging
# In a separate shell, load the same file for the Node gateway:
DOTENV_CONFIG_PATH=.env.staging npm run gateway
```

The hosted gateway URL in the environment is the intended deployed URL, but
it is not deployed yet. For an existing local-only development run, use the
repository's existing `VITE_GATEWAY_URL=http://localhost:8787/muxi` override;
do not use that local-only override in a deployed preview. A deployed preview
must use a same-origin Vite proxy or the real HTTPS staging gateway URL.

The local gateway was started with this environment and checked over loopback:

- `GET /muxi/health` returned `200` with `{"ok":true,"service":"muxi"}`.
- Origin `http://localhost:5173` received the matching CORS allow header.
- Origin `https://evil.example` received `403` and no allow-origin header.
- Unauthenticated `GET /muxi/diagnostics` returned `401` (`Please sign in`).

These are local gateway checks only. They do not prove Supabase Auth HTTP,
a hosted function, a provider call, or a worker connection.

### Server-only settings

Configure these in the staging Edge Function secret store and, separately, in
the worker host's secret store:

- `SUPABASE_URL`: `https://quhzyqmykoojgornkkfk.supabase.co`.
- `SUPABASE_ANON_KEY`: the staging publishable/anon key, only where the server
  needs it; the browser receives only the public key.
- `SUPABASE_SERVICE_ROLE_KEY`: staging only; never expose it to the browser.
- `MUXI_WORKER_URL`: the real public HTTPS URL of the persistent worker.
- `MUXI_WORKER_SECRET`: a new random value of at least 32 characters, shared
  only between the staging gateway and worker.
- `APP_ORIGIN`: the actual frontend origins allowed by the gateway.

Do not paste service-role keys, database passwords, worker secrets, or other
credentials into chat, source code, logs, or frontend files. Use the Supabase
dashboard and the worker host's secret store.

## Staging Auth configuration and remaining blocker

The staging Auth site/redirect settings were updated only on
`quhzyqmykoojgornkkfk`:

- Site URL: `http://localhost:5173`.
- Allowed redirect URIs: local ports 3000, 5173, and 4173 on `localhost` and
  `127.0.0.1`, `https://omuxvi84-max.github.io`,
  `https://omux-agent.vercel.app`, and `omux://reset`.
- Email signup remains enabled; email confirmation remains required;
  unverified-email sign-in remains disabled; JWT expiry remains 3600 seconds;
  refresh-token rotation remains enabled.

**SMTP host/sender are still null.** The connector cannot provision SMTP
credentials. Real registration, email confirmation, login, session
persistence/expiration, logout, and password recovery have therefore not been
tested. The sandbox also failed direct HTTPS access to the staging Supabase
host and the web fetch route, so Auth HTTP could not be attempted from here.
Do not claim those flows are operational. Configure SMTP in the staging
Supabase dashboard or authorize a separate test-confirmation path; use a
disposable test inbox for real email tests. The reserved `.invalid` addresses
used for SQL fixtures are not suitable for real email delivery.

## Disposable staging database/security validation

Two disposable staging auth fixtures were created directly in SQL with reserved
`.invalid` addresses and fake password material. They were **not** evidence of
registration or login. Their triggers created profiles, five default agents
per user, welcome notifications, and `user.created` events as expected.
Disposable rows covered conversations, messages, memories, tasks, scheduled
jobs, job runs, workflow runs, approvals, audit events, stored-file metadata,
and storage object metadata. No production rows were read or copied.

The following checks used SQL transactions with explicit `authenticated`,
`anon`, and `service_role` database roles and explicit JWT claims. They test
PostgreSQL/RLS behavior, not a real Supabase JWT or PostgREST request:

- Each authenticated user saw only their own conversations, messages,
  memories, tasks, jobs, workflow runs, approvals, profiles, agents, and
  stored files; cross-user counts were zero.
- Cross-user conversation insertion was rejected by RLS; a cross-user update
  returned no row. Direct approval updates were denied.
- Anonymous reads of conversations were denied. Authenticated reads of
  `audit_logs` and `worker_registrations` were denied; those tables have no
  client grants.
- Owner-scoped storage object reads returned only the owner's private objects.
  Anonymous reads returned only public avatars. Service-role reads saw all
  three buckets. An owner storage insert succeeded in a rolled-back
  transaction; a cross-user-folder insert was rejected by RLS.
- The owner memory approval RPC completed and saved the disposable memory in a
  rolled-back transaction. Cross-user approval resolution was rejected.
  Owner worker approval returned `approved`; service-role claim and renewal
  returned a lease/renewal success in rollback, while authenticated claiming
  was denied with `42501`.
- Service-role worker registration and heartbeat-style registry update worked
  in rollback. This did not start a worker or prove a hosted heartbeat.
- All rolled-back test rows were absent afterward. The two disposable auth
  fixtures and their known rows were then deleted. Final staging counts were
  zero for auth users, profiles, agents, conversations, messages, memories,
  tasks, scheduled jobs, job runs, workflow runs, approvals, audit logs,
  worker registrations, and storage objects.

Actual storage HTTP upload/download, signed URLs, real conversations through
the gateway, provider-backed agent turns, real tasks/jobs execution, real
audit writes, and remote worker execution remain untested. The SQL fixture
checks must not be reported as end-to-end application tests.

## Security findings to review

No cross-user read/write policy or anonymous private-table/storage access was
found in the checks above. The following are broader than ideal for integrity
or resource control and should be reviewed before calling the staging system
tamper-proof:

- `chat-attachments` is private and owner-folder scoped, but has **no configured
  file-size limit or MIME allowlist**. This matches the source metadata and is
  a resource/content risk, not cross-user access.
- `omux-avatars` intentionally allows public reads of objects in that public
  bucket. Writes/updates/deletes remain owner-folder scoped. Private buckets
  did not expose objects to anonymous users.
- Owner-scoped client `INSERT` policies exist for `agent_events`, `job_runs`,
  `model_usage`, and `notifications`. A user can forge their own execution,
  usage, event, or notification records; these rows are not reliable tamper-
  evident audit/usage evidence until the write path is reviewed. The app's
  existing security tests explicitly preserve some baseline insert policies,
  so no unrequested schema change was made.
- `scheduled_jobs` client inserts are intentional for the Settings UI. They
  still allow users to create their own jobs, not other users' jobs.
- `resolve_approval` is executable by `authenticated`, but its owner check was
  effective in the tested cross-user case. Worker claim/renew functions are
  service-role-only.

## Target decisions and missing inputs

The target is the **new staging Supabase project `omux-staging`**, created
through the connected organization with the free plan and `eu-west-1`.
Project ref: `quhzyqmykoojgornkkfk`. The worker is intended to use an existing
Linux host, but its public HTTPS URL has not been supplied.

Before any further hosted action, obtain:

1. A real persistent public HTTPS worker URL and hosting details.
2. A secure mechanism for supplying the staging service-role key and a new
   worker secret; do not paste either value into chat.
3. SMTP/email delivery for staging, or an explicitly authorized test-
   confirmation path.
4. Confirmation that only `omux-staging` may be changed. Production remains
   excluded.

## Fresh-project schema dependency — resolved for this staging project

A new Supabase project does not contain Muxi's existing tables. This repository
contains the later Muxi migrations, but not the complete baseline migration
history that created `profiles`, `conversations`, `messages`, `memories`,
`approvals`, `audit_logs`, storage objects, and related objects in `omux-ai`.
For `omux-staging`, that gap was resolved with the user-authorized schema-only
clone from `omux-ai`; no rows were copied.

For any other fresh project:

- Do **not** apply only `20261226120000_worker_approvals.sql` and
  `20261226121000_worker_registry.sql`; they depend on the baseline schema.
- Use either a trusted, complete baseline migration set or an explicitly
  authorized **schema-only** clone. Do not copy production user data,
  credentials, or content into staging without separate authorization.
- Verify the baseline tables, RLS policies, auth schema, storage buckets, and
  audit/approval RPCs before applying the two worker migrations.

## Deployment sequence

### 1. Provision and validate staging

Completed for `omux-staging`: project creation, schema-only baseline clone,
both worker migrations, storage buckets, read-only catalog/security checks,
disposable SQL security checks, local gateway checks, and deployment of the
three staging Edge Functions listed below. SMTP, the real worker endpoint,
worker secrets, and runtime verification remain pending.

Do not repeat the completed migrations. Verify the existing migration history
before any future additive change.

### 2. Run one persistent Linux worker as a service

Use Node 24 and a non-root service account. The host must provide Linux user,
mount, and network namespaces plus the binaries required by the sandbox
(`unshare`, BusyBox, and the selected language runtimes). Do not enable a host
bind-mount fallback. Initially enable only the staging shell capability
required for the test; keep browser, Android, external MCP, credential vault,
and Git network access disabled unless separately configured and tested.

A concrete hosting template (replace every placeholder with operator-supplied
values; these are not deployed endpoints):

```text
Install directory: /opt/omux-worker-staging
Service account:   omux-worker (non-root)
Workspace:         /var/lib/omux-worker-staging (private, persistent)
Environment file:  /etc/omux-worker-staging.env (mode 0600, host secret store)
Systemd unit:      omux-worker-staging.service
Private port:      8788
Public HTTPS URL:  https://<operator-supplied-worker-hostname>
Worker identity:   worker-linux-staging-01
```

Install dependencies with `npm ci` from the validated immutable commit. Use a
systemd unit with `User=omux-worker`, `WorkingDirectory=/opt/omux-worker-staging`,
`EnvironmentFile=/etc/omux-worker-staging.env`, and an `ExecStart` such as
`/opt/omux-worker-staging/node_modules/.bin/tsx workers/server.ts`. Configure
`Restart=on-failure`, `RestartSec=5`, and graceful `SIGTERM`/`SIGINT` handling.
Test the required namespace/sandbox permissions before adding further
systemd hardening; the worker must not run as root.

Required worker environment:

- `MUXI_WORKER_ID=worker-linux-staging-01` (stable across restarts).
- `MUXI_WORKER_SECRET`: random value of at least 32 characters, shared only
  with the staging gateway.
- `MUXI_WORKSPACE_ROOT=/var/lib/omux-worker-staging`.
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: staging project only.
- `PORT=8788`.
- `MUXI_WORKER_HEARTBEAT=true` and
  `MUXI_WORKER_HEARTBEAT_INTERVAL_MS=60000` (allowed range 15000–300000).
- `MUXI_ALLOW_SHELL=true` only for the controlled staging test;
  `MUXI_ALLOW_CODE=false`, `MUXI_ALLOW_BROWSER=false`,
  `MUXI_ALLOW_ANDROID=false`, and `MUXI_WORKER_NETWORK=false` for the initial
  test.

Terminate TLS at a reverse proxy with the operator-supplied public HTTPS URL;
keep the Node port private. Provision the environment file through the host's
secret store, not through Git or chat.

Health and heartbeat instructions:

```bash
# Public liveness only; this is not dependency-aware readiness.
curl --fail https://<operator-supplied-worker-hostname>/health

# After deployment, inspect the service and its recent logs without secrets.
sudo systemctl status omux-worker-staging
sudo journalctl -u omux-worker-staging -n 100 --no-pager

# Restart with the same identity, then verify discovery recovers.
sudo systemctl restart omux-worker-staging
```

`GET /health` is unsigned liveness. `GET /capabilities?principal=<uuid>` and
other worker API routes require the gateway's HMAC signature and a valid
principal; do not treat an unsigned health response as readiness. The worker's
heartbeat uses signed loopback `POST /register?heartbeat=1` requests for
principals seen by authenticated API calls, with a 60-second default interval.
Verify `worker_registrations.last_seen` through the service-role-only path and
confirm that an abandoned approval lease expires or can be requeued after a
restart. Do not claim heartbeat recovery until that live test passes.

### 3. Configure the staging gateway

- Store `MUXI_WORKER_URL` and the identical `MUXI_WORKER_SECRET` as staging
  Edge Function secrets.
- Retain the staging Supabase URL, anon key, and service-role key in server-
  side secrets only. Never expose service-role or worker credentials to the app.
- Commit the validated source and generated `deploy/muxi.gateway.ts` and
  `deploy/muxi.min.js` artifacts to an immutable commit.
- Update `deploy/muxi.boot.ts` to reference that artifact commit's full SHA in a
  separate commit, then deploy that boot source to the **staging** `muxi`
  function. Deploying `index.ts` alone is not sufficient.
- Record the function version and artifact SHA as deployment evidence. Verify
  that the function actually loads the new minified `as handler` artifact.

The immutable artifact commit is
`af6d05ddda5678e17a382b41fb69e5165fd5d504`; it contains the validated source
and generated gateway bundles. Boot-update commit
`89acb0c0cf0014994ce55661010820c6475b5645` pins both `SRC` URLs in
`deploy/muxi.boot.ts` to that full artifact SHA.

Hosted deployment evidence for `omux-staging` only:

- `muxi`: ID `f6e511e0-c638-4483-b5f4-8301aff6fe01`, v1, `ACTIVE`,
  `verify_jwt=false`; deployed from `deploy/muxi.boot.ts` with the artifact SHA
  above.
- `muxi-speech`: ID `976bb26a-cddc-4a43-a126-5e79e05573b6`, v1, `ACTIVE`,
  `verify_jwt=false`; its source matches the immutable artifact commit.
- `muxi-jobs`: ID `d5920461-ffcd-40f7-add6-31d0c97dfa77`, v1, `ACTIVE`,
  `verify_jwt=false`; its source matches the immutable artifact commit. A cron
  secret and schedule have not been configured.

A real `GET https://quhzyqmykoojgornkkfk.supabase.co/functions/v1/muxi/health`
request returned `{"ok":true,"service":"muxi"}`. This confirms deployment,
boot loading, and liveness only; it does not prove protected routes, speech
audio, scheduled jobs, or worker execution.

The secret listing includes `APP_ORIGIN` and Supabase names including
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_PUBLISHABLE_KEYS`, `SUPABASE_SECRET_KEYS`, `SUPABASE_DB_URL`, and
`SUPABASE_JWKS`. Their values were not read or copied. Some connector update
calls returned errors even though subsequent listings contain entries, so
runtime use still needs verification. `MUXI_WORKER_URL`,
`MUXI_WORKER_SECRET`, and `MUXI_CRON_SECRET` are not listed.

### 4. Health and recovery monitoring

- Use unsigned `GET /health` for liveness only.
- Use signed `GET /capabilities?principal=...` for dependency-aware readiness.
- Monitor `worker_registrations.last_seen`, heartbeat failures, service
  restarts, execution timeouts, cancellation, and audit write failures.
- On restart, retain the same `MUXI_WORKER_ID`; verify that heartbeat discovery
  recovers and that abandoned approval leases expire or can be requeued.

## Real staging execution checklist

Use a disposable staging user/principal, a disposable test inbox, and a
disposable workspace. Do not use production accounts or data.

0. Configure staging SMTP or an authorized test-confirmation path, then run
   registration, email confirmation, login, session persistence, token
   expiration/refresh, logout, and password recovery through the real Auth
   HTTP API/browser. Test both allowed and disallowed redirect origins.
1. Start the worker and verify public HTTPS `/health`.
2. Through the staging gateway adapter, register the remote worker and confirm
   a signed heartbeat advances `last_seen`.
3. Discover capabilities and confirm shell is ready only because the actual
   isolation and shell checks passed.
4. Submit a harmless approved shell task through the normal gateway approval
   flow; verify that it is not executed while pending.
5. Approve the owner-scoped request through `resolve_approval`; verify the
   worker claims and renews the lease.
6. Execute a disposable command such as writing and printing a fixed test
   string under `/workspace`; verify the returned result and workspace file.
7. Start a harmless long-running command and cancel it through the gateway;
   verify `cancelled` and that the process is gone.
8. Query staging audit rows and verify actor/resource/action metadata, terminal
   status, and absence of command arguments and credentials.
9. Stop the worker and verify gateway timeout/disconnection behavior without
   reporting a false successful result.
10. Restart the same worker identity and verify registration/heartbeat recovery.
11. Exercise real conversations/messages, memory, tasks/jobs, approvals, audit
    events, workflow runs, storage uploads/downloads, and relevant RPCs through
    the app/gateway, including anonymous, authenticated, service-role, and
    cross-user cases. Preserve non-secret evidence and clean up disposable
    staging rows and workspaces only with authorization.

## Security regression checks

- HMAC exact-path/body signing, timestamp skew, nonce replay, and wrong-secret
  rejection.
- Owner-scoped approval enforcement and atomic lease exclusion.
- Workspace traversal, symlink, sensitive-file, output-size, and timeout checks.
- Secret isolation: no service-role key, worker secret, credential vault key, or
  command secret in frontend code, logs, or audit details.
- MCP private-address/DNS/redirect restrictions and explicit permission lists.
- Worker principal isolation, cancellation ownership, and fail-closed sandbox
  behavior.

## Capability gates

Playwright/Chromium, Android/ADB, external MCP, remote Git, SMS, and native
Android notification behavior remain unavailable until their real prerequisites
are configured and actual execution tests pass. Adapter existence, unit tests,
or a ready health response alone is not evidence of operational capability.

## Rollback and evidence

Keep the previous immutable gateway artifact and boot source available. To
rollback, restore the prior staging function version and disable the staging
worker URL; do not alter production. Record project ref, function version,
artifact SHA, worker ID, test command results, audit row IDs, and any failures.

## Immediate next user action

Configure SMTP/email delivery in the **omux-staging** Supabase dashboard (or
authorize a separate test-confirmation path). In that dashboard, verify that
the listed service-role secret is the intended staging key, and add the real
`MUXI_WORKER_URL` and `MUXI_WORKER_SECRET`; add `MUXI_CRON_SECRET` and a schedule
if scheduled jobs are required. Provide the worker URL through the operator
channel and use the dashboard/worker host secret store for secrets. Do not
paste secrets into this conversation. After those changes, run the protected
Auth, gateway, storage, jobs, and worker runtime checks.
