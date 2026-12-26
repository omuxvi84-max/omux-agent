// Optional gateway -> execution-worker adapter. No Node APIs are used here so
// the same module can run in Deno and the local Node gateway.
import {
  isWorkerTool, requiresApproval as policyRequiresApproval, WORKER_TOOL_BY_NAME, WORKER_TOOL_DEFINITIONS,
  type WorkerToolDefinition, type WorkerToolName,
} from '../../../workers/policy.ts';
import { safeError, signWorkerRequest, type WorkerExecutionResult } from '../../../workers/protocol.ts';

export type RuntimeEnvironment = (name: string) => string;
type Fetch = typeof fetch;
type Capability = {
  name: string;
  category: string;
  label: string;
  version: string;
  risk: 'low' | 'medium' | 'high';
  summary: string;
  schema: Record<string, unknown>;
  status: 'ready' | 'needs_setup';
  server?: string;
  tool?: string;
};
type CapabilityBody = {
  sandbox?: { linux?: boolean; shell?: boolean; python?: boolean; node?: boolean; git?: boolean };
  browser?: { enabled?: boolean; ready?: boolean };
  android?: { enabled?: boolean; ready?: boolean };
  mcp?: Array<{ id?: string; ready?: boolean }>;
  tools?: Array<Omit<Capability, 'status'>>;
  workers?: unknown;
  registryAvailable?: boolean;
};
type RuntimeConfig = { url: string; secret: string; fetch: Fetch };
const cache = new Map<string, { at: number; body: CapabilityBody }>();

function config(env: RuntimeEnvironment): RuntimeConfig | null {
  const url = (env('MUXI_WORKER_URL') || env('WORKER_URL')).replace(/\/$/, '');
  const secret = env('MUXI_WORKER_SECRET') || env('WORKER_SECRET');
  if (!url || !secret) return null;
  try { new URL(url); } catch { return null; }
  if (!/^https?:\/\//i.test(url) || secret.length < 32) return null;
  return { url, secret, fetch: globalThis.fetch };
}

async function request(config: RuntimeConfig, method: string, path: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const headers = await signWorkerRequest(config.secret, method, path, raw);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Worker request timed out')), 12_000);
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  try {
    const response = await config.fetch(`${config.url}${path}`, {
      method, headers: { ...headers, ...(raw ? { 'Content-Type': 'application/json' } : {}) }, body: raw || undefined, signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || `Worker returned ${response.status}`);
    return data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function ready(name: string, body: CapabilityBody, server?: string): boolean {
  const sandbox = body.sandbox ?? {};
  if (name === 'worker_shell') return sandbox.linux === true && sandbox.shell === true;
  if (name === 'worker_python') return sandbox.python === true;
  if (name === 'worker_node') return sandbox.node === true;
  if (['worker_files', 'worker_process', 'worker_orchestrate'].includes(name)) return sandbox.linux === true;
  if (name === 'worker_git') return sandbox.linux === true && sandbox.git === true;
  if (name === 'browser_automation') return body.browser?.enabled === true && body.browser.ready === true;
  if (name === 'android_execute') return body.android?.enabled === true && body.android.ready === true;
  if (name === 'mcp_call') return Boolean(body.mcp?.some((server) => server.ready));
  if (name.startsWith('mcp_')) return Boolean(body.mcp?.some((entry) => entry.ready && (!server || entry.id === server)));
  return false;
}

async function capabilities(principal: string, env: RuntimeEnvironment): Promise<{ config: RuntimeConfig; body: CapabilityBody } | null> {
  const cfg = config(env);
  if (!cfg) return null;
  const key = `${cfg.url}|${principal}`;
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < 10_000) return { config: cfg, body: cached.body };
  const body = await request(cfg, 'GET', `/capabilities?principal=${encodeURIComponent(principal)}`) as CapabilityBody;
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), body });
  return { config: cfg, body };
}

function asCapabilities(body: CapabilityBody): Capability[] {
  return (body.tools ?? []).filter((tool) => tool && typeof tool.name === 'string').map((tool) => ({
    ...tool, risk: ['low', 'medium', 'high'].includes(tool.risk) ? tool.risk : 'medium',
    schema: tool.schema && typeof tool.schema === 'object' ? tool.schema : { type: 'object' },
    status: ready(tool.name, body, tool.server) ? 'ready' : 'needs_setup',
  }));
}

function spec(tool: Capability): Record<string, unknown> {
  return { type: 'function', function: { name: tool.name, description: tool.summary.slice(0, 500), parameters: tool.schema } };
}

export async function resolve(name: string, principal: string, env: RuntimeEnvironment): Promise<{ spec: Record<string, unknown>; meta: WorkerToolDefinition; capability: Capability } | null> {
  if (!isWorkerTool(name) && !name.startsWith('mcp_')) return null;
  const definition = isWorkerTool(name) ? WORKER_TOOL_BY_NAME.get(name) : undefined;
  try {
    const current = await capabilities(principal, env);
    if (!current) {
      if (!definition) return null;
      const capability: Capability = { name, category: definition.category, label: definition.label, version: definition.version, risk: definition.risk, summary: definition.summary, schema: definition.schema as Record<string, unknown>, status: 'needs_setup' };
      return { spec: spec(capability), meta: definition, capability };
    }
    const capability = asCapabilities(current.body).find((tool) => tool.name === name);
    if (!capability) return definition ? {
      spec: spec({ name, category: definition.category, label: definition.label, version: definition.version, risk: definition.risk, summary: definition.summary, schema: definition.schema as Record<string, unknown>, status: 'needs_setup' }),
      meta: definition, capability: { name, category: definition.category, label: definition.label, version: definition.version, risk: definition.risk, summary: definition.summary, schema: definition.schema as Record<string, unknown>, status: 'needs_setup' },
    } : null;
    return { spec: spec(capability), meta: definition ?? {
      name: name as WorkerToolName, category: 'network', label: capability.label, version: '1', risk: capability.risk,
      timeoutMs: 30_000, retries: 0, summary: capability.summary, schema: capability.schema,
    }, capability };
  } catch {
    if (!definition) return null;
    const capability: Capability = { name, category: definition.category, label: definition.label, version: definition.version, risk: definition.risk, summary: definition.summary, schema: definition.schema as Record<string, unknown>, status: 'needs_setup' };
    return { spec: spec(capability), meta: definition, capability };
  }
}

export async function toolSpecs(principal: string, env: RuntimeEnvironment, disabled: Set<string>): Promise<Record<string, unknown>[]> {
  try {
    const current = await capabilities(principal, env);
    if (!current) return [];
    return asCapabilities(current.body).filter((tool) => tool.status === 'ready' && !disabled.has(tool.name)).map(spec);
  } catch { return []; }
}

export async function catalog(principal: string, env: RuntimeEnvironment, disabled: Set<string>): Promise<{
  configured: boolean; available: Array<Record<string, unknown>>; unavailable: Array<Record<string, unknown>>; workers: unknown; mcp: unknown;
}> {
  const cfg = config(env);
  if (!cfg) return {
    configured: false, available: [], workers: [], mcp: [],
    unavailable: WORKER_TOOL_DEFINITIONS.map((tool) => ({
      id: tool.name, category: tool.category, title: tool.label,
      reason: disabled.has(tool.name) ? 'Turned off in Settings.' : 'An execution worker URL and shared secret are not configured.',
    })),
  };
  try {
    const current = await capabilities(principal, env);
    if (!current) throw new Error('Worker is not configured');
    const tools = asCapabilities(current.body);
    const unavailable = tools.filter((tool) => disabled.has(tool.name) || tool.status !== 'ready').map((tool) => ({
      id: tool.name, category: tool.category, title: tool.label,
      reason: disabled.has(tool.name) ? 'Turned off in Settings.' : 'This worker capability is not ready or is not configured.',
    }));
    if (current.body.registryAvailable === false) unavailable.push({ id: 'worker_registry', category: 'runtime', title: 'Worker discovery', reason: 'The shared registration registry is unavailable; existing executions are unaffected.' });
    return {
      configured: true,
      available: tools.map((tool) => ({
        name: tool.name, category: tool.category, label: tool.label, version: tool.version, risk: tool.risk,
        summary: tool.summary, status: disabled.has(tool.name) ? 'off' : tool.status,
      })),
      unavailable,
      workers: current.body.workers ?? [], mcp: current.body.mcp ?? [],
    };
  } catch {
    return { configured: true, available: [], unavailable: [{ id: 'worker_gateway', category: 'runtime', title: 'Execution worker', reason: 'The configured worker could not be reached. Existing tools are unaffected.' }], workers: [], mcp: [] };
  }
}

export function mapRequest(name: string, args: Record<string, unknown>, capability?: Capability): { tool: string; args: Record<string, unknown> } {
  if (name.startsWith('mcp_') && name !== 'mcp_call' && capability?.server && capability.tool) {
    return { tool: 'mcp_call', args: { server: capability.server, tool: capability.tool, arguments: args } };
  }
  return { tool: name, args };
}

export function requiresApproval(tool: string, args: Record<string, unknown>): boolean {
  return isWorkerTool(tool) ? policyRequiresApproval(tool, args) : true;
}

export async function execute(
  requestValue: { tool: string; args: Record<string, unknown> }, principal: string, env: RuntimeEnvironment, signal?: AbortSignal,
): Promise<WorkerExecutionResult> {
  const cfg = config(env);
  if (!cfg) throw new Error('Execution worker is not configured');
  const id = crypto.randomUUID();
  try {
    const started = await request(cfg, 'POST', '/executions', { id, principal, tool: requestValue.tool, args: requestValue.args }, signal);
    if (!started?.id || started.id !== id) throw new Error('Worker did not return the requested execution id');
    const deadline = Date.now() + 120_000;
    for (;;) {
      if (signal?.aborted) throw new Error('Execution was cancelled');
      const result = await request(cfg, 'GET', `/executions/${id}?principal=${encodeURIComponent(principal)}`, undefined, signal) as WorkerExecutionResult;
      if (['completed', 'failed', 'cancelled', 'awaiting_approval'].includes(result.status)) return result;
      if (Date.now() > deadline) throw new Error('Execution worker timed out');
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  } catch (error) {
    // The id is idempotent: DELETE is harmless if creation never reached the
    // worker, and is essential if the response was lost after creation.
    await request(cfg, 'DELETE', `/executions/${id}?principal=${encodeURIComponent(principal)}`).catch(() => {});
    throw error;
  }
}

export function prompt(env: RuntimeEnvironment): string {
  return config(env)
    ? 'Configured execution workers are separate from this device. Use only tools whose live catalog status is ready, follow approval requests, and never ask for or reveal worker credentials.'
    : 'You cannot run operating-system shell commands, ADB, Playwright, SMS, or other people\'s accounts.';
}

export function errorText(error: unknown): string { return safeError(error); }
