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

The gateway exposes only capabilities whose live health is `ready`. Existing
local tools continue to work when no worker is configured. Worker capabilities
are shown as `needs_setup` rather than being silently presented as available.

### Worker tools

- `worker_shell`, `worker_python`, `worker_node`: real scratch-root Linux,
  Python and Node execution. Shell is disabled unless `MUXI_ALLOW_SHELL=true`.
- `worker_files`: workspace-confined read/list/stat/write/mkdir/delete with
  traversal and symlink checks.
- `worker_git`: basic repository operations in the same workspace. Network
  operations additionally require `MUXI_WORKER_NETWORK=true` and an explicit
  `MUXI_GIT_ALLOWED_HOSTS` allowlist; arbitrary Git options are rejected.
- `worker_process`: list/cancel executions owned by the same principal.
- `worker_orchestrate`: bounded sequential steps and at-most-three parallel
  read-only steps, with output verification and retry/continue policies.
- `browser_automation`: Playwright navigation, forms, screenshots,
  downloads/uploads and credential-reference login when a browser is installed.
- `android_execute`: ADB device discovery, screen/UI hierarchy capture, taps,
  swipes, text and shared-storage transfer when ADB and an authorized device
  are available.
- `mcp_call` and discovered `mcp_*` tools: stdio and streamable HTTP MCP,
  permission allow/deny lists, bounded discovery and JSON Schema validation.

## Security and approval flow

1. Gateway and worker share a random secret of at least 32 characters. Requests
   are HMAC-SHA256 signed over protocol, method, exact path/query, timestamp,
   nonce and exact body. Timestamp skew and replay are checked.
2. Each principal gets a separate workspace derived from a SHA-256 hash of its
   user ID. Shell, Python, Node and Git scratch execution uses user/mount/network
   namespaces and a chroot; there is no unsafe host-shell fallback. MCP stdio
   commands are trusted, operator-configured host processes rather than
   per-command scratch sandboxes; do not configure untrusted stdio servers on a
   shared worker. Playwright and ADB likewise require their own host/device
   trust boundaries.
3. Sensitive operations never run from model output alone. The gateway creates
   a pending approval with the service role. Browser clients can only create
   `save_memory` approvals. The existing owner-only `resolve_approval` RPC is
   the confirmation step.
4. `claim_worker_approval` atomically leases one approved row to one worker.
   The worker verifies owner, tool, exact arguments and lease before execution;
   approval row ID is also the execution ID, making retries idempotent. The
   worker renews live leases while executing; an abandoned lease can be
   reclaimed, and the owner can requeue only an expired or unclaimed request.
5. Worker completion is conditional on the lease and writes a terminal status
   and a metadata-only audit event. Command arguments and credentials are not
   written to audit events. Approval cards show pending, waiting, requeueable,
   expired and terminal states; worker requests are not hidden by the memory
   approval's 15-minute display window.
6. Output is bounded. Errors redact URLs, common keys/tokens, password
   assignments, email addresses and absolute host paths. Tool/page/MCP output is
   untrusted data, not instructions.
7. The worker has per-principal API/execution rate windows and request/body,
   output, process and execution timeouts. Registrations expire from `active`
   status after five minutes without a heartbeat.

## Capability status

| Area | Current evidence |
| --- | --- |
| Signed HTTP API, replay protection, rate limits | Implemented; local HTTP integration tests |
| Workspace files and traversal/symlink protection | Implemented; unit/integration tests |
| Python and Node isolation | Implemented; real scratch-root tests |
| Shell | Adapter implemented; approval-gated smoke coverage, disabled by default |
| Git | Adapter implemented; dangerous-option and network fail-closed checks; no remote repository test yet |
| Orchestration/cancellation | Implemented; unit tests including approval-time cancellation |
| Credential vault | AES-256-GCM file vault implemented and tested; provisioning is an operator/deployment task |
| MCP stdio and HTTP | Implemented; real local JSON-RPC fixture tests |
| Playwright | Real adapter implemented; no Chromium binary/device run in this environment |
| ADB/Android | Real adapter implemented; no authorized Android device run in this environment |
| Native Android screen capture/UI/notification bridge | Not implemented in this increment; no APK was built or release path triggered |
| Persistent worker registration | Supabase table/repository implemented; migration not applied by this local change |
| Multi-endpoint gateway failover/load balancing | Pending; gateway currently uses `MUXI_WORKER_URL` |

No capability is reported as tested on real browser, Android, Git remote or
hosted worker infrastructure unless that test was actually run.

## Deployment requirements

Apply these additive migrations in order before enabling worker approvals or
persistent discovery:

1. `supabase/migrations/20261226120000_worker_approvals.sql`
2. `supabase/migrations/20261226121000_worker_registry.sql`

Run the worker as a separate Linux service (`npm run worker`) with:

- `MUXI_WORKER_SECRET`: same random value configured on the gateway;
- `MUXI_WORKSPACE_ROOT`: a private persistent directory, not a shared checkout;
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`: for approval leases, audit and
  shared registration; the service key must never be sent to a browser;
- `MUXI_ALLOW_SHELL=false` unless shell execution is explicitly required;
- `MUXI_WORKER_NETWORK=false` by default; enable it only with
  `MUXI_GIT_ALLOWED_HOSTS` for Git network operations;
- optional `MUXI_MCP_SERVERS` JSON array, `MUXI_BROWSER_EXECUTABLE`,
  `MUXI_ADB_PATH`/`MUXI_ANDROID_SERIAL`, and the encrypted credential vault
  settings shown in `.env.example`.

The gateway needs `MUXI_WORKER_URL` and the same `MUXI_WORKER_SECRET`. Rebuild
the deployment artifacts with `node scripts/bundle-muxi.mjs`, then use the
existing boot/deployment chain. The hosted edge runtime cannot itself execute
OS commands, ADB or Playwright; the separate worker is required.

## Verification

```bash
npx tsc --noEmit
npm test
node scripts/bundle-muxi.mjs
```

The local suite includes the original gateway/registry tests plus worker,
HTTP, registry, security and MCP fixture tests. Browser, Android and remote
Git/worker infrastructure still require the explicit live checks described
above.
