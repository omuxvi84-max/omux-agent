import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ApprovalRepository } from '../../workers/approvals';
import { WorkerEngine } from '../../workers/engine';
import { McpWorker } from '../../workers/mcp';
import { MemoryWorkerRegistry } from '../../workers/registry';
import { signWorkerRequest } from '../../workers/protocol';
import { createWorkerServer } from '../../workers/server';
import { isolationAvailable } from '../../workers/sandbox';
import * as runtime from '../../supabase/functions/muxi/runtime';

const USER = '11111111-1111-4111-8111-111111111111';
const APPROVAL = '44444444-4444-4444-8444-444444444444';
const SECRET = 'worker-integration-test-secret-with-at-least-32-characters';

async function listen(server: ReturnType<typeof createWorkerServer>): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: ReturnType<typeof createWorkerServer>, engine: WorkerEngine): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await engine.close();
}

async function eventually(check: () => Promise<void>, timeoutMs = 6_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try { await check(); return; } catch (error) { last = error; }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw last instanceof Error ? last : new Error('Condition was not met');
}

function signedCall(base: string, method: string, route: string, body?: Record<string, unknown>, secret = SECRET) {
  const raw = body ? JSON.stringify(body) : '';
  return signWorkerRequest(secret, method, route, raw).then((headers) => fetch(`${base}${route}`, {
    method, headers: { ...headers, ...(raw ? { 'Content-Type': 'application/json' } : {}) }, body: raw || undefined,
  }));
}

describe('gateway to worker integration', () => {
  it('automatically registers a signed heartbeat and discovers only real capabilities', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omux-heartbeat-integration-'));
    const registry = new MemoryWorkerRegistry();
    const engine = new WorkerEngine({ workspaceRoot: root, workerId: 'worker-heartbeat' });
    const server = createWorkerServer({
      secret: SECRET, engine, mcp: new McpWorker([]), registry,
      workerId: 'worker-heartbeat', heartbeat: true, heartbeatIntervalMs: 40,
    });
    const base = await listen(server);
    try {
      const response = await signedCall(base, 'GET', `/capabilities?principal=${USER}`);
      expect(response.status).toBe(200);
      await eventually(async () => {
        const rows = await registry.list(USER);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: 'worker-heartbeat', status: 'active' });
        expect(rows[0].capabilities).toContain('worker_files');
      });
      const first = (await registry.list(USER))[0];
      await new Promise((resolve) => setTimeout(resolve, 100));
      const second = (await registry.list(USER))[0];
      expect(Date.parse(second.lastSeen)).toBeGreaterThan(Date.parse(first.lastSeen));
      const unsigned = await fetch(`${base}/register?heartbeat=1`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ principal: USER, workerId: 'worker-heartbeat', capabilities: [] }),
      });
      expect(unsigned.status).toBe(401);
    } finally {
      await close(server, engine);
    }
  });

  it('runs a real gateway-adapter file workflow over signed HTTP', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omux-gateway-integration-'));
    const approvals: ApprovalRepository = { authorize: async () => {}, approved: async () => [], complete: async () => {} };
    const engine = new WorkerEngine({ workspaceRoot: root, approvals, workerId: 'worker-gateway' });
    const server = createWorkerServer({ secret: SECRET, engine, approvals, mcp: new McpWorker([]), workerId: 'worker-gateway' });
    const base = await listen(server);
    const env = (name: string) => name === 'MUXI_WORKER_URL' ? base : name === 'MUXI_WORKER_SECRET' ? SECRET : '';
    try {
      const specs = await runtime.toolSpecs(USER, env, new Set());
      expect(specs.some((spec) => (spec.function as { name: string }).name === 'worker_files')).toBe(true);
      const outcome = await runtime.execute({ tool: 'worker_files', args: { action: 'list', path: '.' } }, USER, env);
      expect(outcome).toMatchObject({ status: 'completed', ok: true });
      expect(outcome.result).toEqual([]);
    } finally {
      await close(server, engine);
    }
  });

  it('executes and cancels an approved isolated shell command through the signed API', async () => {
    if (!await isolationAvailable()) return;
    const root = await mkdtemp(path.join(tmpdir(), 'omux-shell-integration-'));
    const approvals: ApprovalRepository = {
      authorize: async (request) => {
        if (request.id !== APPROVAL || request.workerId !== 'worker-shell') throw new Error('Approval lease mismatch');
      },
      approved: async () => [], complete: async () => {},
    };
    const engine = new WorkerEngine({ workspaceRoot: root, approvals, allowShell: true, workerId: 'worker-shell' });
    const server = createWorkerServer({ secret: SECRET, engine, approvals, mcp: new McpWorker([]), workerId: 'worker-shell' });
    const base = await listen(server);
    const approval = { id: APPROVAL, approved: true as const, workerId: 'worker-shell' };
    try {
      const started = await signedCall(base, 'POST', '/executions', {
        principal: USER, tool: 'worker_shell', approval,
        args: { command: "printf 'gateway-worker-ok' > /workspace/result.txt; printf 'gateway-worker-ok'" },
      });
      expect(started.status).toBe(202);
      const id = (await started.json()).id;
      await eventually(async () => {
        const response = await signedCall(base, 'GET', `/executions/${id}?principal=${USER}`);
        const result = await response.json();
        expect(result).toMatchObject({ status: 'completed', ok: true, result: { exitCode: 0, stdout: 'gateway-worker-ok' } });
      });
      expect(await readFile(path.join(await engine.workspaceFor(USER), 'result.txt'), 'utf8')).toBe('gateway-worker-ok');

      const cancelling = await signedCall(base, 'POST', '/executions', {
        principal: USER, tool: 'worker_shell', approval, args: { command: 'sleep 30' },
      });
      const cancelId = (await cancelling.json()).id;
      await eventually(async () => { expect(engine.get(cancelId, USER)?.status).toBe('running'); });
      const cancelled = await signedCall(base, 'DELETE', `/executions/${cancelId}?principal=${USER}`);
      expect(cancelled.status).toBe(200);
      await eventually(async () => {
        const response = await signedCall(base, 'GET', `/executions/${cancelId}?principal=${USER}`);
        expect(await response.json()).toMatchObject({ status: 'cancelled', ok: false });
      });
    } finally {
      await close(server, engine);
    }
  });
});
