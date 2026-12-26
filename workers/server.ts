import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { SupabaseApprovalRepository, type ApprovalRepository } from './approvals';
import { CredentialVault } from './credentials';
import { WorkerEngine } from './engine';
import { McpWorker, parseMcpConfigs } from './mcp';
import { configuredWorkerId, MemoryWorkerRegistry, SupabaseWorkerRegistry, type WorkerRegistry } from './registry';
import { WORKER_TOOL_DEFINITIONS, workerToolReady, type WorkerHealth } from './policy';
import { WorkerHeartbeat } from './heartbeat';
import { safeError, verifyWorkerRequest, type WorkerExecutionRequest, type WorkerExecutionResult } from './protocol';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BODY = 1024 * 1024;

function json(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body), 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const length = Number(req.headers['content-length'] ?? 0);
  if (length > MAX_BODY) throw new Error('Request body is too large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY) throw new Error('Request body is too large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function headersOf(req: IncomingMessage): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(req.headers).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]));
}

export function workerConfig(env: NodeJS.ProcessEnv = process.env): {
  secret: string; engine: WorkerEngine; approvals?: ApprovalRepository; mcp: McpWorker; registry: WorkerRegistry;
  workerId: string; heartbeat: boolean; heartbeatIntervalMs: number;
} {
  const secret = env.MUXI_WORKER_SECRET ?? '';
  if (secret.length < 32) throw new Error('MUXI_WORKER_SECRET must contain at least 32 characters');
  const localId = `worker-${hostname().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64)}`;
  const workerId = configuredWorkerId(env.MUXI_WORKER_ID || localId);
  const heartbeatIntervalMs = Number(env.MUXI_WORKER_HEARTBEAT_INTERVAL_MS ?? 60_000);
  if (!Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 15_000 || heartbeatIntervalMs > 300_000) {
    throw new Error('MUXI_WORKER_HEARTBEAT_INTERVAL_MS must be between 15000 and 300000');
  }
  const mcpList = parseMcpConfigs(env.MUXI_MCP_SERVERS ?? '');
  const mcp = new McpWorker(mcpList);
  const credentials = CredentialVault.fromEnv(env);
  const approvals = env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
    ? new SupabaseApprovalRepository({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY, workerId }) : undefined;
  const registry = env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY
    ? new SupabaseWorkerRegistry({ url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY })
    : new MemoryWorkerRegistry();
  const engine = new WorkerEngine({
    workspaceRoot: path.resolve(env.MUXI_WORKSPACE_ROOT || path.join(tmpdir(), 'omux-worker')),
    allowShell: env.MUXI_ALLOW_SHELL === 'true', allowCode: env.MUXI_ALLOW_CODE !== 'false',
    allowBrowser: env.MUXI_ALLOW_BROWSER === 'true', allowAndroid: env.MUXI_ALLOW_ANDROID === 'true',
    browserExecutable: env.MUXI_BROWSER_EXECUTABLE, adbPath: env.MUXI_ADB_PATH, androidSerial: env.MUXI_ANDROID_SERIAL,
    credentials, approvals, mcp, mcpConfigs: mcpList, workerId,
  });
  return { secret, engine, approvals, mcp, registry, workerId, heartbeat: env.MUXI_WORKER_HEARTBEAT !== 'false', heartbeatIntervalMs };
}

type WorkerServerOptions = Omit<ReturnType<typeof workerConfig>, 'registry' | 'workerId' | 'heartbeat' | 'heartbeatIntervalMs'> & {
  registry?: WorkerRegistry;
  workerId?: string;
  heartbeat?: boolean;
  heartbeatIntervalMs?: number;
};

export function createWorkerServer(config: WorkerServerOptions = workerConfig()): ReturnType<typeof createServer> {
  const { secret, engine } = config;
  const registry = config.registry ?? new MemoryWorkerRegistry();
  const workerId = configuredWorkerId(config.workerId ?? engine.id);
  const seenPrincipals = new Set<string>();
  let heartbeat: WorkerHeartbeat | undefined;
  const pending = new Map<string, { principal: string; result: WorkerExecutionResult }>();
  const discover = async (principal: string) => {
    try { return { available: true, rows: await registry.list(principal) }; }
    catch { return { available: false, rows: [] }; }
  };
  const registrationCapabilities = async (): Promise<string[]> => {
    const health = await engine.health() as WorkerHealth;
    const ready = WORKER_TOOL_DEFINITIONS.filter((tool) => workerToolReady(tool.name, health)).map((tool) => tool.name);
    const dynamic = await config.mcp.catalog().catch(() => []);
    return [...new Set([...ready, ...dynamic.map((tool) => tool.qualifiedName)])]
      .filter((name) => /^[a-zA-Z0-9_.:-]{1,80}$/.test(name)).slice(0, 100);
  };
  const recentNonces = new Map<string, number>();
  const rateWindows = new Map<string, { window: number; count: number }>();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://worker');
    const route = `${req.method} ${url.pathname}`;
    try {
      if (route === 'GET /health') return json(res, 200, { ok: true, service: 'omux-execution-worker', version: '1' });
      const raw = await bodyOf(req);
      let principal = url.searchParams.get('principal') ?? '';
      let parsed: Record<string, unknown> = {};
      if (raw) {
        try { parsed = JSON.parse(raw) as Record<string, unknown>; } catch { return json(res, 400, { error: 'Invalid JSON' }); }
        if (req.method === 'POST' && typeof parsed.principal === 'string') principal = parsed.principal;
      }
      if (!UUID.test(principal)) return json(res, 401, { error: 'A signed worker principal is required' });
      const now = Date.now();
      for (const [nonce, expiry] of recentNonces) if (expiry <= now) recentNonces.delete(nonce);
      const authenticated = await verifyWorkerRequest(secret, req.method ?? 'GET', `${url.pathname}${url.search}`, raw, headersOf(req), now, recentNonces);
      if (!authenticated) return json(res, 401, { error: 'Worker authentication failed' });
      seenPrincipals.add(principal);
      const window = Math.floor(now / 60_000);
      const heartbeatRequest = url.pathname === '/register' && url.searchParams.get('heartbeat') === '1';
      const action = url.pathname === '/executions' && req.method === 'POST' ? 'execute' : heartbeatRequest ? 'heartbeat' : 'api';
      const bucketKey = `${principal}:${action}`;
      const bucket = rateWindows.get(bucketKey);
      const count = bucket?.window === window ? bucket.count + 1 : 1;
      rateWindows.set(bucketKey, { window, count });
      if (rateWindows.size > 5_000) {
        for (const [key, value] of rateWindows) if (value.window < window - 1) rateWindows.delete(key);
      }
      if (count > (action === 'execute' ? 30 : action === 'heartbeat' ? 1_000 : 120)) return json(res, 429, { error: 'Worker rate limit exceeded' });
      if (route === 'GET /capabilities') {
        const health = await engine.health() as Record<string, unknown>;
        const mcpTools = await (config.mcp.catalog());
        const registration = await discover(principal);
        const workers = registration.rows.map((row) => ({ id: row.id, capabilities: row.capabilities, status: row.status, lastSeen: row.lastSeen }));
        void heartbeat?.register(principal);
        return json(res, 200, { ...health, registryAvailable: registration.available, workers, tools: [...WORKER_TOOL_DEFINITIONS, ...mcpTools.map((tool) => ({
          name: tool.qualifiedName, category: 'network', label: `MCP · ${tool.server}`, version: '1', risk: 'medium', summary: tool.description, schema: tool.schema,
          server: tool.server, tool: tool.name,
        }))] });
      }
      if (route === 'POST /register') {
        const id = typeof parsed.workerId === 'string' ? parsed.workerId : '';
        if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return json(res, 400, { error: 'Invalid worker id' });
        if (heartbeatRequest && id !== workerId) return json(res, 403, { error: 'Heartbeat worker identity mismatch' });
        const capabilities = heartbeatRequest ? await registrationCapabilities() : Array.isArray(parsed.capabilities)
          ? parsed.capabilities.filter((value): value is string => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(value)).slice(0, 100)
          : [];
        await registry.register({ id, principal, capabilities });
        return json(res, 200, { registered: true, id, ...(heartbeatRequest ? { heartbeat: true } : {}) });
      }
      if (route === 'GET /workers') {
        const registration = await discover(principal);
        const workers = registration.rows.map((row) => ({
          id: row.id, capabilities: row.capabilities, registeredAt: row.registeredAt, lastSeen: row.lastSeen, status: row.status,
        }));
        return json(res, 200, { workers, registryAvailable: registration.available });
      }
      if (route === 'POST /executions') {
        const request = parsed as unknown as WorkerExecutionRequest;
        if (request.principal !== principal) return json(res, 403, { error: 'Principal mismatch' });
        const id = typeof parsed.id === 'string' && UUID.test(parsed.id) ? parsed.id : crypto.randomUUID();
        if (pending.has(id) || engine.get(id, principal)) return json(res, 409, { error: 'Execution id already exists' });
        const initial: WorkerExecutionResult = { id, principal, tool: String(request.tool ?? ''), status: 'queued', ok: false, startedAt: new Date().toISOString() };
        pending.set(id, { principal, result: initial });
        void engine.execute(request, id).then((result) => {
          pending.set(id, { principal, result });
        }).catch((error) => {
          pending.set(id, { principal, result: { ...initial, status: 'failed', ok: false, error: safeError(error), finishedAt: new Date().toISOString() } });
        });
        return json(res, 202, { id, status: 'queued' });
      }
      const execution = /^\/executions\/([0-9a-f-]{36})$/i.exec(url.pathname);
      if (execution && req.method === 'GET') {
        const result = engine.get(execution[1], principal) ?? pending.get(execution[1])?.result;
        if (!result || result.principal !== principal) return json(res, 404, { error: 'Execution not found' });
        return json(res, 200, result);
      }
      if (execution && req.method === 'DELETE') {
        const current = pending.get(execution[1]);
        if (current && current.principal !== principal) return json(res, 404, { error: 'Execution not found' });
        if (current && !['queued', 'running'].includes(current.result.status)) return json(res, 409, { error: 'Execution already finished' });
        const cancelled = engine.cancel(execution[1], principal) || (current ? engine.requestCancellation(execution[1], principal) : false);
        if (current) current.result = { ...current.result, status: 'cancelled', ok: false, error: 'Execution was cancelled', finishedAt: new Date().toISOString() };
        return cancelled ? json(res, 200, { cancelled: true }) : json(res, 404, { error: 'Execution not found' });
      }
      return json(res, 404, { error: 'Not found' });
    } catch (error) {
      return json(res, 400, { error: safeError(error) });
    }
  });
  server.on('listening', () => {
    const address = server.address();
    if (!address || typeof address === 'string') return;
    heartbeat = new WorkerHeartbeat({
      secret, workerId, endpoint: () => `http://127.0.0.1:${address.port}`,
      principals: () => seenPrincipals, capabilities: registrationCapabilities,
      intervalMs: config.heartbeatIntervalMs,
    });
    if (config.heartbeat === true) heartbeat.start();
  });
  let approvalPollRunning = false;
  const poller = setInterval(() => {
    if (approvalPollRunning) return;
    approvalPollRunning = true;
    void engine.processApproved().catch(() => {}).finally(() => { approvalPollRunning = false; });
  }, 2_000);
  poller.unref();
  server.on('close', () => { heartbeat?.stop(); clearInterval(poller); void engine.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  const config = workerConfig();
  const server = createWorkerServer(config);
  const port = Number(process.env.PORT ?? 8788);
  server.listen(port, '0.0.0.0', () => console.log(`OMUX execution worker listening on 0.0.0.0:${port}`));
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
