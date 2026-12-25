# Security verification result

Date: 2026-12-25
Repository: `omux-agent` (`omux-public-fix`, branch `main`, base commit `0a85453`, hardening commit `ed1c501`)
Live project checked: `omux-ai` (`cfqztbkcjmvrainaxgrn`, eu-west-1)
Local checks: `npm run typecheck` clean, `npm test` 44/44 passed, `npm run build` succeeded.

> **Deployment status:** the repository changes below are implemented and unit-tested, but the new migration and updated Edge Functions are **not deployed** to the live project yet. The environment's `SUPABASE_ACCESS_TOKEN` returns `401 Invalid access token`, there is no Supabase CLI session, and no dashboard credentials are available in this workspace. See "Remaining blockers".

## Control verification matrix

| # | Control | Implementation location | Verified in repo / tests | Verified on live project | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Supabase Auth (email/password, reset, Android recovery link, min 8 chars) | `src/components/AuthGate.tsx` | Typecheck + build | `/auth/v1/settings`: email enabled, anonymous off, signup on, `mailer_autoconfirm: true`; throwaway sign-ups worked | Implemented; auth dashboard hardening is a blocker (see B2) |
| 2 | Gateway authentication on all routes except `GET /health` | `supabase/functions/muxi/index.ts` (`authenticate`, `handler`) | Unit: anonymous chat 401, bad token 401 | Live: anonymous `chat` 401, `diagnostics` 401, `speech` 401; deleted-user token 403 from Auth | Verified live (deployed version) |
| 3 | Password re-authentication for account deletion | `muxi/index.ts` (`deleteAccount`), `src/lib/api.ts` (`deleteAccount`), `src/components/Panels.tsx` | Unit: missing/wrong password rejected; correct password deletes | Live deployed version predates this control; old endpoint accepted confirmation only | Implemented, **pending deploy** |
| 4 | RLS enabled + owner-scoped policies on all user tables | `supabase/migrations/20261225070000_security_hardening.sql` (12 tables) | Static security tests assert RLS, grants, policies, no approval update policy | Live pre-migration audit: anon reads on all 12 tables returned `200 []`; user B saw 0 of A's rows; B updates/deletes affected 0 rows; B inserts into A's data `403 42501` | Existing RLS verified; hardened policy set **pending migration apply** |
| 5 | Message role restriction (`user`/`assistant` only, owned conversation) | Migration (`messages_insert_own`, `messages_update_own`) | Static test asserts `role in ('user','assistant')` | **Gap found live:** A inserted `role='system'` into own conversation (`201`). Gateway ignores system rows in history, but clients could write them | **Fixed in migration, pending apply** |
| 6 | Approval lifecycle cannot be tampered with directly | Migration: `approvals` select/insert only; `resolve_approval` security definer with owner + pending check + content validation | Static tests; existing unit test "asks for approval instead of saving memory" | Live `resolve_approval` worked; approval flow test account cleaned up | Hardened in migration, **pending apply** |
| 7 | Least-privilege table grants; no anon table access | Migration: `revoke all ... from anon`, per-table `grant` to `authenticated`, `api_rate_limits`/`audit_logs` no client grants | Static tests | Anon reads currently return `[]` under RLS; revokes add defense-in-depth | **Pending migration apply** |
| 8 | Migrations present and ordered | `supabase/migrations/20261223210000_muxi_agent_backend.sql`, `20261225070000_security_hardening.sql` | Both files reviewed; new one is idempotent (drops/recreates policies, `create or replace` functions) | Base migration already applied live (`messages.seq` present, e.g. next value 727) | New migration **not applied** (blocker B1) |
| 9 | Edge Function secrets server-side only | `muxi/index.ts` (`env`, `PROVIDERS`, `authenticate`, `diagnostics`, `live`), `muxi-speech/index.ts`, `src/lib/config.ts`, `.env.example` | Static test forbids provider/service keys in `src/lib/api.ts`; git-history scan found no provider keys, service role keys or keystores; `.env.example` has placeholders only | Live `diagnostics` returned configured/reachable booleans only: groq, gemini, openrouter, nvidia all `true`; `search: true`; live model `gemini-4-live`; response contained no key-like strings | Verified; `APP_ORIGIN` must be set on deploy (B3) |
| 10 | CORS origin allowlist (no wildcard) | `muxi/index.ts` (`NATIVE_ORIGINS`, `allowedOrigins`, `corsHeaders`, `originAllowed`, `handler`); `muxi-speech/index.ts` same helpers | Unit: allowed origin reflected, `Vary: Origin`, evil origin `403` with no ACAO, preflight `204`/`403`, `https://localhost` allowed | **Vulnerability confirmed live:** preflight from `https://evil.example` returned `access-control-allow-origin: *` on both functions | **Fixed in code, pending deploy** (blocker B1) |
| 11 | Rate limits (per user per minute) | Migration `consume_rate_limit`; gateway `limit()` calls: chat 30, live 10, diagnostics 6, export 3, account_delete 3; speech 40 | Unit: limited flag returns `429` for chat/export; static tests assert each bucket | Live RPC returned `true, true, false` for `max_per_minute=2`; anon RPC `401 permission denied`; old function accepted `max=0` (returned false) | Existing limit verified; validation/cleanup + new buckets **pending apply/deploy** |
| 12 | Account deletion (storage sweep + auth delete + cascade) | `muxi/index.ts` (`deleteAccount`); `api.ts`; `Panels.tsx`; migration RLS | Unit: deletes storage files then auth user; wrong password rejected | Live: deleted 5 throwaway accounts (B, A, C, diagnostics user, etc.) with rows/files; each returned `{"deleted":true}`; deleted token then got `403 user_not_found`; deleting a conversation cascaded its messages (`[]`) | Core deletion verified live; password re-auth + audit log **pending deploy** |
| 13 | Data export | `muxi/index.ts` (`exportAccount`, `fetchAll`); `src/lib/api.ts` (`exportData`); `Panels.tsx` Settings button | Unit: `200`, `muxi-export-v1`, attachment filename, `no-store`, signed file link, no service key; rate limit `429` | Live authenticated `GET /muxi/export` returned `404 Not found` (route not deployed yet) | **Implemented, pending deploy** (blocker B1) |
| 14 | Logging hygiene / redaction | `muxi/index.ts` (`redact`, `log`, `audit`), `muxi-speech/index.ts` structured warning; client `useTable` logs table + message only | Unit: redaction removes email, JWT, key-like token and UUID; static test forbids old unredacted provider logs | Provider failure unit test confirms client never receives upstream detail; live responses had generic errors | Implemented; audit write is best-effort (B4) |
| 15 | Privacy controls (memory toggle, delete/clear, export, private files, signed URLs, MIME/size caps) | `src/App.tsx`, `src/components/Panels.tsx`, `src/lib/api.ts`, `muxi/index.ts` (`systemPrompt` memory gate, `attachFiles`), migration bucket update | Unit/static: export/delete-all/clear-memory controls present; memory toggle in system prompt code; build passes | Live: B could not download/list A's file (`404`/`[]`); B upload into A path `403`; `text/html` upload `415 invalid_mime_type`; public URL `404 Bucket not found`; signed URL `200` with `exp=iat+300` | Storage/file privacy verified live; new controls **pending deploy** |
| 16 | Private bucket config (public=false, 12 MB limit, MIME allowlist) | Migration `update storage.buckets ...`; prior migration allowed MIME types | Static test asserts `public = false`, `file_size_limit = 12582912` | Live bucket is private (public endpoint 404) and rejects `text/html` (415); size cap not exercised live | MIME/private verified; explicit size cap **pending migration apply** |
| 17 | Repo secret hygiene | `.gitignore`, `.env.example`, `android/app/build.gradle` (env vars only) | `git log --all -p` scan for provider/service keys and keystores: none; only public Supabase anon key in `src/lib/config.ts` (by design) | n/a | Verified |
| 18 | Security headers on Edge responses | `corsHeaders()` in both functions: `nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cache-Control: no-store` on JSON | Unit checks `Cache-Control` and CORS headers | Live Edge responses already include HSTS; new headers **pending deploy** | Implemented, **pending deploy** |

## Live audit evidence (2026-12-25)

- Anonymous `GET /rest/v1/<table>?select=*&limit=1` for `profiles, conversations, messages, memories, agents, approvals, audit_logs, stored_files, tasks, preferences, model_usage, api_rate_limits`: all `200 []`.
- Two throwaway accounts A and B created with autoconfirmed email. B reading A's rows returned `[]` for every table; B PATCH/DELETE on A's conversation/message/memory returned `[]` (0 rows); B INSERT with A's `user_id` or into A's conversation returned `403 42501`.
- A could INSERT `role='system'` into own conversation (`201`) — **fixed by new migration policy**.
- Storage: B download A file `404`, B list A prefix `[]`, B upload to A prefix `403`, A download own file `200`, signed URL created with 300 s expiry, `text/html` upload `415`.
- Rate limit RPC: `consume_rate_limit('audit_probe', 2)` -> `true, true, false, false`; anonymous call `401 permission denied`.
- Edge CORS: `OPTIONS /functions/v1/muxi/chat` with `Origin: https://evil.example` returned `access-control-allow-origin: *` — **fixed in code**.
- Diagnostics: all four providers configured/reachable, Exa search configured, live model selected; no key-like values in response.
- Account deletion: test accounts with rows in every table deleted successfully via `DELETE /muxi/account`; subsequent auth lookup returned `user_not_found`; conversation delete cascaded messages.
- All throwaway test accounts were deleted; no test data intentionally left behind.

## Remaining blockers

**B1 — Deploy migration and Edge Functions (owner: deployment operator).**
`SUPABASE_ACCESS_TOKEN` in this environment returns `401 Invalid access token` from `https://api.supabase.com/v1/projects`, and no Supabase CLI login/session exists. Until a valid token/dashboard session is used, the live project still has:
- wildcard CORS on `muxi` and `muxi-speech`,
- no `GET /muxi/export`,
- account deletion without password re-authentication,
- the `messages` `role='system'` client-insert gap,
- legacy policies/grants not rebuilt by `20261225070000_security_hardening.sql`.

Apply the migration, set secrets, deploy both functions (`verify_jwt` off), then run `npm run test:live` (updated to test export, evil-origin `403`, system-role rejection, wrong-password deletion, password-confirmed deletion).

**B2 — Supabase Auth dashboard hardening (owner: project owner with dashboard access).**
Live `/auth/v1/settings` reports `mailer_autoconfirm: true` (email ownership not proven), `disable_signup: false`, no CAPTCHA configured, and MFA/password policy cannot be read or set with the anon key. Recommended: enable email confirmation, enable CAPTCHA/leaked-password protection, set password minimum length (12) and JWT expiry, add production redirect URLs to the allowlist, and review Auth rate limits. Open sign-up plus per-user API limits still allows account creation abuse until CAPTCHA/rate limiting is enabled.

**B3 — `APP_ORIGIN` secret must be set at deploy time.**
The allowlist defaults to native Capacitor + localhost dev origins only. If `APP_ORIGIN` is unset, the production web origin will receive `403`. Set `APP_ORIGIN=https://<production-web-origin>` (comma-separated if multiple) in the `muxi` and `muxi-speech` secrets before deploying.

**B4 — Audit/usage retention and monitoring.**
`audit_logs` writes from the gateway are best-effort (`SUPABASE_SERVICE_ROLE_KEY` required; failures logged, not fatal). No scheduled retention/purge exists for `audit_logs` or `model_usage`; add a scheduled SQL job if retention is required. Audit rows contain no PII by design.

**B5 — Static web hosting headers.**
The repo build (`dist/`) does not control hosting headers. Configure CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy` and frame restrictions at the web host/CDN; Edge Functions already send these headers after deploy.

**B6 — Residual: session persistence.**
Supabase JS persists sessions in WebView/localStorage by default (web and Android). This is standard for the SDK but means a compromised WebView profile can read the session token; consider Capacitor secure storage if the threat model requires it. No action taken to avoid breaking existing sessions.
