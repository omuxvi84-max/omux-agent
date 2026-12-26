import { describe, expect, it, vi } from 'vitest';
import { MemoryWorkerRegistry, SupabaseWorkerRegistry } from '../../workers/registry';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

describe('worker registration registry', () => {
  it('keeps peer registrations isolated by principal and reports heartbeats', async () => {
    const registry = new MemoryWorkerRegistry();
    await registry.register({ id: 'worker-a', principal: USER_A, capabilities: ['files'] });
    await registry.register({ id: 'worker-a', principal: USER_B, capabilities: ['shell'] });
    expect(await registry.list(USER_A)).toMatchObject([{ id: 'worker-a', capabilities: ['files'], status: 'active' }]);
    expect(await registry.list(USER_B)).toMatchObject([{ id: 'worker-a', capabilities: ['shell'], status: 'active' }]);
  });

  it('uses service-role PostgREST without exposing a client registry policy', async () => {
    let requestUrl = '';
    let requestInit: RequestInit | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requestUrl = String(input);
      requestInit = init;
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const registry = new SupabaseWorkerRegistry({ url: 'https://example.supabase.co', serviceKey: 'service-test-key', fetch: fetchMock as typeof fetch });
    await registry.register({ id: 'worker-a', principal: USER_A, capabilities: ['files'] });
    expect(requestUrl).toContain('/rest/v1/rpc/register_worker');
    expect(requestInit?.method).toBe('POST');
    expect(JSON.parse(String(requestInit?.body))).not.toHaveProperty('registered_at');
    expect(requestInit?.headers).toMatchObject({ Authorization: 'Bearer service-test-key' });
    expect(await registry.list(USER_A)).toEqual([]);
  });
});
