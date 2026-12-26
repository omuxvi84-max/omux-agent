import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SupabaseApprovalRepository, type ApprovalRepository } from '../../workers/approvals';
import { WorkerEngine } from '../../workers/engine';

const USER = '11111111-1111-4111-8111-111111111111';
const APPROVAL = '44444444-4444-4444-8444-444444444444';
const future = () => new Date(Date.now() + 60_000).toISOString();
const row = () => ({
  id: APPROVAL, user_id: USER, tool_id: 'worker_files', status: 'approved',
  input: { runtime: 'worker', args: { action: 'write', path: 'hello.txt', content: 'hello' } },
  worker_claimed_by: 'worker-one', worker_lease_until: future(), expires_at: future(),
});
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

describe('database approval leases', () => {
  it('rejects an expired or unleased authorization even with matching arguments', async () => {
    const fetch = vi.fn(async () => response([{ ...row(), worker_lease_until: new Date(Date.now() - 1).toISOString() }]));
    const repository = new SupabaseApprovalRepository({ url: 'https://db.test', serviceKey: 'service-key', fetch: fetch as typeof fetch, workerId: 'worker-one' });
    await expect(repository.authorize({ id: APPROVAL, principal: USER, tool: 'worker_files', args: { action: 'write', path: 'hello.txt', content: 'hello' } })).rejects.toThrow('lease');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('claims only live rows and renews through the service-role RPC', async () => {
    const fetch = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/rpc/claim_worker_approval')) return response([
        { ...row(), id: '11111111-1111-4111-8111-111111111111', worker_lease_until: new Date(Date.now() - 1).toISOString() },
        row(),
      ]);
      if (url.includes('/rpc/renew_worker_approval')) return response(true);
      return response([]);
    });
    const repository = new SupabaseApprovalRepository({ url: 'https://db.test', serviceKey: 'service-key', fetch: fetch as typeof fetch, workerId: 'worker-one' });
    const claimed = await repository.claim('worker-one');
    expect(claimed).toHaveLength(1);
    expect(claimed[0].id).toBe(APPROVAL);
    await expect(repository.renew(APPROVAL, 'worker-one')).resolves.toBe(true);
    expect(String(fetch.mock.calls.at(-1)?.[0])).toContain('/rpc/renew_worker_approval');
  });
});

describe('approved worker processing', () => {
  it('does not fall back to unleased approved polling', async () => {
    const repository: ApprovalRepository = {
      authorize: vi.fn(async () => {}), approved: vi.fn(async () => [row()]), complete: vi.fn(async () => {}),
    };
    const engine = new WorkerEngine({ workspaceRoot: await mkdtemp(path.join(tmpdir(), 'omux-approval-test-')), approvals: repository });
    await expect(engine.processApproved()).resolves.toBe(0);
    expect(repository.authorize).not.toHaveBeenCalled();
    await engine.close();
  });

  it('claims, executes, renews and completes an approved operation', async () => {
    const repository: ApprovalRepository = {
      authorize: vi.fn(async () => {}), approved: vi.fn(async () => []), complete: vi.fn(async () => {}),
      claim: vi.fn(async () => [row()]), renew: vi.fn(async () => true),
    };
    const engine = new WorkerEngine({ workspaceRoot: await mkdtemp(path.join(tmpdir(), 'omux-approval-test-')), approvals: repository });
    await writeFile(path.join(await engine.workspaceFor(USER), 'hello.txt'), 'hello');
    await expect(engine.processApproved()).resolves.toBe(1);
    expect(repository.claim).toHaveBeenCalledOnce();
    expect(repository.renew).toHaveBeenCalled();
    expect(repository.complete).toHaveBeenCalledWith(APPROVAL, expect.objectContaining({ status: 'completed', ok: true }), expect.any(String));
    await engine.close();
  });
});
