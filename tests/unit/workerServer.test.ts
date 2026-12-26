import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ApprovalRepository } from '../../workers/approvals';
import { WorkerEngine } from '../../workers/engine';
import { McpWorker } from '../../workers/mcp';
import { signWorkerRequest } from '../../workers/protocol';
import { createWorkerServer } from '../../workers/server';
import * as runtime from '../../supabase/functions/muxi/runtime';

const USER = '11111111-1111-4111-8111-111111111111';
const SECRET = 'worker-server-test-secret-with-at-least-32-characters';

describe('execution worker HTTP API', () => {
  it('requires signed requests and reports real execution status', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omux-server-test-'));
    const approvals: ApprovalRepository = { authorize: async () => {}, approved: async () => [], complete: async () => {} };
    const engine = new WorkerEngine({ workspaceRoot: root, approvals });
    const mcp = new McpWorker([]);
    const server = createWorkerServer({ secret: SECRET, engine, approvals, mcp });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    const base = `http://127.0.0.1:${address.port}`;
    const call = async (method: string, route: string, body?: Record<string, unknown>, signed = true) => {
      const raw = body ? JSON.stringify(body) : '';
      const headers = signed ? await signWorkerRequest(SECRET, method, route, raw) : {};
      return fetch(`${base}${route}`, { method, headers: { ...headers, ...(raw ? { 'Content-Type': 'application/json' } : {}) }, body: raw || undefined });
    };
    const wait = async (id: string) => {
      for (let i = 0; i < 50; i++) {
        const response = await call('GET', `/executions/${id}?principal=${USER}`);
        const result = await response.json();
        if (['completed', 'failed', 'cancelled', 'awaiting_approval'].includes(result.status)) return result;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error('Execution did not finish');
    };
    try {
      expect((await call('GET', `/capabilities?principal=${USER}`, undefined, false)).status).toBe(401);
      const capabilities = await (await call('GET', `/capabilities?principal=${USER}`)).json();
      expect(capabilities.tools.some((tool: { name: string }) => tool.name === 'worker_files')).toBe(true);
      expect(capabilities.sandbox.shell).toBe(false);
      const registered = await call('POST', '/register', { principal: USER, workerId: 'worker-a', capabilities: ['files'] });
      expect(registered.status).toBe(200);
      const workers = await (await call('GET', `/workers?principal=${USER}`)).json();
      expect(workers.workers[0]).toMatchObject({ id: 'worker-a', status: 'active' });
      const started = await call('POST', '/executions', { principal: USER, tool: 'worker_files', args: { action: 'list', path: '.' } });
      expect(started.status).toBe(202);
      const id = (await started.json()).id;
      expect(await wait(id)).toMatchObject({ status: 'completed', ok: true });
      const sensitive = await call('POST', '/executions', { principal: USER, tool: 'worker_files', args: { action: 'write', path: 'not-written.txt', content: 'no' } });
      const sensitiveId = (await sensitive.json()).id;
      expect(await wait(sensitiveId)).toMatchObject({ status: 'awaiting_approval', approvalRequired: true });
      const previousUrl = process.env.MUXI_WORKER_URL;
      const previousSecret = process.env.MUXI_WORKER_SECRET;
      process.env.MUXI_WORKER_URL = base;
      process.env.MUXI_WORKER_SECRET = SECRET;
      const env = (name: string) => process.env[name] ?? '';
      try {
        const specs = await runtime.toolSpecs(USER, env, new Set());
        expect(specs.some((tool) => (tool.function as { name: string }).name === 'worker_files')).toBe(true);
        const catalog = await runtime.catalog(USER, env, new Set(['worker_files']));
        expect(catalog.available.find((tool) => tool.name === 'worker_files')?.status).toBe('off');
        const outcome = await runtime.execute({ tool: 'worker_files', args: { action: 'list', path: '.' } }, USER, env);
        expect(outcome).toMatchObject({ status: 'completed', ok: true });
      } finally {
        if (previousUrl === undefined) delete process.env.MUXI_WORKER_URL; else process.env.MUXI_WORKER_URL = previousUrl;
        if (previousSecret === undefined) delete process.env.MUXI_WORKER_SECRET; else process.env.MUXI_WORKER_SECRET = previousSecret;
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await engine.close();
    }
  });
});
