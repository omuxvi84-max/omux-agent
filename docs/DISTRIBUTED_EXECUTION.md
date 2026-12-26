# Distributed execution architecture

## What is implemented

The expansion keeps the existing Muxi gateway, registry, validation, execution
engine, audit trail and Settings catalog. An optional Node execution worker is
separate from the hosted Edge Function and from the Android app.

```text
Muxi app -> authenticated Muxi gateway -> signed HTTPS worker API
                                             |
                                             +-> per-user scratch workspace
                                             +-> approval lease queue (Supabase)
                                             +-> shared worker registration table
                                             +-> MCP stdio/HTTP servers
                                             +-> optional Playwright / ADB adapters
```

The model is given only tools whose live health is `ready`; other worker tools
are shown as `needs_setup`. Existing local tools continue to work when no worker
is configured. The hosted Edge Function cannot itself execute OS commands,
Playwright, ADB, SMS, or account APIs.

### Worker tools

- `worker_shell`, `worker_python`, `worker_node`: real scratch-root Linux,
  Python and Node execution. Shell is disabled unless `MUXI_ALLOW_SHELL=true`;
  Python and Node disappear from the ready catalog when `MUXI_ALLOW_CODE=false`.
- `worker_files`: workspace-confined read/list/stat/write/mkdir/delete with
  traversal, sensitive-file and symlink checks.
- `worker_git`: basic repository operations in the same workspace. Network
  operations additionally require `MUXI_WORKER_NETWORK=true` and an explicit
  `MUXI_GIT_ALLOWED_HOSTS` allowlist; arbitrary Git options are rejected.
- `worker_process`: list/cancel executions owned by the same principal.
- `worker_orchestrate`: bounded sequential steps and at-most-three parallel
  read-only steps, with output verification and retry/continue policies.
- `browser_automation`: Playwright navigation, forms, screenshots, downloads/
  uploads and credential-reference login when a browser is installed. The
  `authenticate` action requires an explicit `successSelector`; a login is
  reported as `verified` only when that element confirms the post-login state.
  Missing confirmation fails before credentials are submitted; navigation alone
  is not treated as proof of login.
- `android_execute`: ADB device discovery, screen/UI hierarchy capture, taps,
  swipes, text and shared-storage transfer when ADB and an authorized device
  are available.
- `mcp_call` and discovered `mcp_*` tools: stdio and streamable HTTP MCP,
  permission allow/deny lists, bounded discovery and JSON Schema validation.
  HTTP MCP uses public HTTPS or explicit loopback HTTP fixtures; private
  addresses, credentialed URLs and redirects are rejected.

## Security and approval flow

1. Gateway and worker share a random secret of at least 32 characters. Requests
   are HMAC-SHA256 signed over protocol, method, exact path/query, timestamp,
   nonce and exact body. Timestamp skew and replay are checked.
2. Each principal gets a separate workspace derived from a SHA-256 hash of its
   user ID. Shell, Python, Node and Git scratch execution uses user/mount/network
   namespaces and a chroot; there is no unsafe host-shell fallback. Scratch
   mounts/chroot must remain inside `unshare -Ur -m`; execution fails closed if
   that boundary is unavailable. MCP stdio commands are trusted, operator-
   configured host processes rather than per-command scratch sandboxes; do not
   configure untrusted stdio servers on a shared worker. Playwright and ADB
   likewise require their own host/device trust boundaries.
3. Sensitive operations never run from model output alone. The gateway creates
   a pending approval with the service role. Browser clients can only create
   `save_memory` approvals. The existing owner-only `resolve_approval` RPC is
   the confirmation step.
4. `claim_worker_approval` atomically leases one approved row to one worker.
   The worker verifies owner, tool, exact arguments and lease before execution;
   approval row ID is also the execution ID, making retries idempotent. The
   repository and engine use the same configured `MUXI_WORKER_ID`; the worker
   renews live leases while executing. An abandoned lease can be reclaimed,
   and the owner can requeue only an expired or unclaimed request.
5. Worker completion is conditional on the lease and writes a terminal status
   and a metadata-only audit event. Audit rows include the existing actor and
   resource fields required by the schema; command arguments and credentials
   are not written to audit events. Approval cards show pending, waiting,
   requeueable, expired and terminal states; worker requests are not hidden by
   the memory approval's 15-minute display window.
6. Output is bounded. Errors redact URLs, common keys/tokens, password
   assignments, email addresses and absolute host paths. Tool/page/MCP output
   is untrusted data, not instructions.
7. The worker has per-principal API/execution rate windows and request/body,
   output, process and execution timeouts. The normal worker entrypoint starts
   an automatic signed heartbeat for each principal that has contacted it.
   Heartbeats use the existing `/register?heartbeat=1` endpoint and actual
   health-derived capabilities, not client-supplied readiness claims. The
   default interval is 60 seconds; registrations become `stale` after five
   minutes without a heartbeat.

## Capability status

Local verification does not imply hosted deployment. The following table
distinguishes executed tests from adapters that still need infrastructure.

| Area | Current evidence |
| --- | --- |
| Signed HTTP API, replay protection, rate limits | Implemented; real loopback HTTP integration and protocol tests |
| Automatic registration heartbeat/discovery | Implemented; real signed loopback heartbeat test with an in-memory registry |
| Workspace files and traversal/symlink protection | Implemented; real gateway-adapter file execution and unit/integration tests |
| Python and Node isolation | Implemented; real scratch-root tests |
| Shell | Implemented; real approved isolated shell execution and HTTP cancellation test, disabled by default |
| Git | Adapter implemented; dangerous-option and network fail-closed checks; no remote repository test yet |
| Orchestration/cancellation/timeouts | Implemented; unit tests including approval-time and running-process cancellation; adapter timeout checks |
| Credential vault | AES-256-GCM file vault implemented and tested; provisioning is an operator/deployment task |
| MCP stdio and HTTP | Implemented; real local JSON-RPC fixture tests and destination validation; no external MCP server test yet |
| Playwright | Real adapter implemented; no Chromium binary/device run in this environment |
| ADB/Android | Real adapter implemented; no `adb` binary or authorized Android device run in this environment |
| Native Android screen capture/UI/notification bridge | Not implemented in this increment; no APK was built or release path triggered |
| Persistent worker registration | Supabase table/repository and heartbeat implemented; migration and hosted registry are not deployed by this local change |
| Audit logging | Gateway/worker insert shapes and metadata covered by tests; hosted audit writes remain unverified |
| Multi-endpoint gateway failover/load balancing | Pending; gateway currently uses one `MUXI_WORKER_URL` |

No capability is reported as tested on real browser, Android, external MCP,
remote Git or hosted worker infrastructure unless that test was actually run.

## Deployment requirements

Apply these additive migrations in order through an explicitly authorized
Supabase deployment process before enabling worker approvals or persistent
discovery:

1. `supabase/migrations/20261226120000_worker_approvals.sql`
2. `supabase/migrations/20261226121000_worker_registry.sql`

Run the worker as a separate Linux service (`npm run worker`) with a separate
environment file. Required settings are:

- `MUXI_WORKER_SECRET`: the same random value configured on the gateway;
- `MUXI_WORKER_ID`: a stable unique ID such as `worker-linux-01` (recommended;
  the default is derived from the hostname and is not suitable for identical
  hostnames across workers);
- `MUXI_WORKSPACE_ROOT`: a private persistent directory, not a shared checkout;
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: required for shared approval
  leases, audit and persistent registration; the service key must never be sent
  to a browser;
- `PORT=8788` when the worker is run separately from the local gateway;
- `MUXI_ALLOW_SHELL=false` unless shell execution is explicitly required;
- `MUXI_WORKER_NETWORK=false` by default; enable it only with
  `MUXI_GIT_ALLOWED_HOSTS` for Git network operations;
- optional `MUXI_MCP_SERVERS` JSON array, `MUXI_BROWSER_EXECUTABLE`,
  `MUXI_ADB_PATH`/`MUXI_ANDROID_SERIAL`, and the encrypted credential vault
  settings shown in `.env.example`.

`MUXI_WORKER_HEARTBEAT=true` is the normal default. Set it to `false` only for a
deliberate test/special deployment; `MUXI_WORKER_HEARTBEAT_INTERVAL_MS` accepts
15000–300000 milliseconds. Without Supabase configuration the worker uses an
in-memory registry and cannot complete database-backed approvals; that is a
local/development mode, not a hosted deployment.

The gateway needs `MUXI_WORKER_URL` and the same `MUXI_WORKER_SECRET`. Use a
public HTTPS worker URL for the hosted Edge Function. The gateway also needs
its Supabase service-role configuration for worker approval creation and audit.

Rebuild the deployment artifacts with:

```bash
node scripts/bundle-muxi.mjs
npm run typecheck
npm test
npm run build
```

The established gateway deployment chain requires all of the following:

1. Commit and push the source and generated `deploy/muxi.gateway.ts` /
   `deploy/muxi.min.js` artifacts to an immutable commit.
2. Update the full commit SHA in the `SRC` URLs in `deploy/muxi.boot.ts` to that
   artifact commit. Since a file cannot pin the SHA of the commit containing
   itself, use an artifact commit followed by a separate boot-update commit.
3. Update the hosted `muxi` edge function with that boot source. Deploying
   `supabase/functions/muxi/index.ts` alone is insufficient: the hosted boot
   loader must load the minified `as handler` artifact.
4. Verify worker `/health`, authenticated gateway `/tools`, a signed
   gateway-to-worker execution, approval completion and audit metadata.

The GitHub **Release** workflow currently builds GitHub Pages and an APK only;
it does not deploy the gateway or start a worker. No production migration,
secret, function, device or APK release is performed by the local checks above.

## Verification

```bash
npx tsc --noEmit
npm test
node scripts/bundle-muxi.mjs
npm run build
```

The local suite includes the original gateway/registry tests plus worker,
HTTP, registry, security and MCP fixture tests. The current local run passed
116 tests in 14 files, type checking, the production build and gateway
bundling. Browser, Android, external MCP, remote Git and hosted worker/
Supabase infrastructure still require the explicit live checks described
above.
