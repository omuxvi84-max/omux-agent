import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync('supabase/migrations/20261225070000_security_hardening.sql', 'utf8');
const gateway = readFileSync('supabase/functions/muxi/index.ts', 'utf8');
const speech = readFileSync('supabase/functions/muxi-speech/index.ts', 'utf8');
const clientApi = readFileSync('src/lib/api.ts', 'utf8');
const panels = readFileSync('src/components/Panels.tsx', 'utf8');

const TABLES = [
  'profiles', 'conversations', 'messages', 'memories', 'agents', 'tasks',
  'approvals', 'stored_files', 'preferences', 'model_usage', 'api_rate_limits', 'audit_logs',
];

describe('database security migration', () => {
  it('enables RLS on every application table', () => {
    for (const table of TABLES) {
      expect(migration).toMatch(new RegExp(`alter table public\\.${table} enable row level security`, 'i'));
    }
  });

  it('removes anonymous table privileges and keeps rate limits private', () => {
    expect(migration).toMatch(/revoke all on table[\s\S]*from anon;/i);
    expect(migration).toMatch(/revoke all on table public\.api_rate_limits from public, anon, authenticated;/i);
    expect(migration).toMatch(/no policies and no grants/i);
  });

  it('creates owner-scoped policies for user data', () => {
    for (const table of ['profiles', 'conversations', 'memories', 'agents', 'tasks', 'preferences']) {
      expect(migration).toContain(`create policy ${table}_select_own`);
      expect(migration).toContain(`create policy ${table}_insert_own`);
      expect(migration).toContain(`create policy ${table}_update_own`);
      expect(migration).toContain(`create policy ${table}_delete_own`);
    }
    expect(migration).toContain('create policy messages_insert_own');
    expect(migration).toContain("role in ('user', 'assistant')");
    expect(migration).toContain('create policy stored_files_select_own');
    expect(migration).toContain('create policy approvals_select_own');
    expect(migration).not.toContain('create policy approvals_update_own');
    expect(migration).toContain('create policy model_usage_insert_own');
  });

  it('hardens approval execution and rate limit input', () => {
    expect(migration).toMatch(/create or replace function public\.resolve_approval[\s\S]*security definer/i);
    expect(migration).toMatch(/create or replace function public\.consume_rate_limit[\s\S]*max_per_minute < 1 or max_per_minute > 600/i);
    expect(migration).toMatch(/update storage\.buckets[\s\S]*set public = false, file_size_limit = 12582912/i);
  });
});

describe('edge function controls', () => {
  it('uses an origin allowlist instead of a wildcard', () => {
    expect(gateway).not.toMatch(/Access-Control-Allow-Origin['"]?\s*:\s*['"]\*/);
    expect(speech).not.toMatch(/Access-Control-Allow-Origin['"]?\s*:\s*['"]\*/);
    expect(gateway).toContain("env('APP_ORIGIN')");
    expect(speech).toContain("env('APP_ORIGIN')");
    expect(gateway).toContain('Origin not allowed');
    expect(speech).toContain('Origin not allowed');
  });

  it('keeps secrets server-side and logs redacted', () => {
    expect(clientApi).not.toMatch(/GROQ_API_KEY|OPENROUTER_API_KEY|GEMINI_API_KEY|NVIDIA_API_KEY|EXA_API_KEY|SERVICE_ROLE/);
    expect(gateway).toContain('export function redact');
    expect(gateway).toContain("log('warn', 'provider_failed'");
    expect(gateway).not.toContain("console.warn('provider failed'");
    expect(speech).toContain("event: 'edge_speech_failed'");
  });

  it('rate-limits chat, live, diagnostics, speech, export and deletion', () => {
    expect(gateway).toContain("await limit(ctx, 'chat', 30)");
    expect(gateway).toContain("await limit(ctx, 'live', 10)");
    expect(gateway).toContain("await limit(ctx, 'diagnostics', 6)");
    expect(gateway).toContain("await limit(ctx, 'export', 3)");
    expect(gateway).toContain("await limit(ctx, 'account_delete', 3)");
    expect(speech).toContain("bucket_name: 'speech', max_per_minute: 40");
  });

  it('exposes export and re-authenticated deletion to the client', () => {
    expect(gateway).toContain("if (route === 'GET export')");
    expect(gateway).toContain("body.confirm !== 'DELETE'");
    expect(gateway).toContain("auth/v1/token?grant_type=password");
    expect(gateway).toContain("body.password");
    expect(clientApi).toContain('export async function exportData');
    expect(clientApi).toContain('export async function deleteAllChats');
    expect(clientApi).toContain('export async function clearMemories');
    expect(clientApi).toContain('deleteAccount(password: string)');
    expect(panels).toContain('Download my data');
    expect(panels).toContain('Delete all chats');
    expect(panels).toContain('Clear all memories');
    expect(panels).toContain('type="password"');
  });
});
