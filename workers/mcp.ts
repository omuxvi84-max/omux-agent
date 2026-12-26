import { spawn, type ChildProcess } from 'node:child_process';
import { assertPublicUrl, publicHostname } from './browser';
import { stableStringify } from './protocol';
import { validateJsonSchema } from './schema';

export type McpServerConfig = {
  id: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  allowTools?: string[];
  denyTools?: string[];
  timeoutMs?: number;
};

type DiscoveredTool = { name: string; description?: string; inputSchema?: Record<string, unknown> };
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };

const cleanEnv = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/tmp', LANG: 'C.UTF-8' };
const idPattern = /^[a-zA-Z0-9_-]{1,80}$/;
const toolPattern = /^[a-zA-Z0-9_-]{1,120}$/;
const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const LOOPBACK_HTTP = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function localHttp(url: URL): boolean {
  return url.protocol === 'http:' && LOOPBACK_HTTP.has(url.hostname.toLowerCase());
}

function validateMcpUrl(url: URL): void {
  if (url.username || url.password || url.hash) throw new Error('MCP HTTP URL must be a credential-free public HTTPS or local URL');
  if (url.protocol === 'https:') {
    if (!publicHostname(url.hostname.replace(/^\[|\]$/g, ''))) throw new Error('MCP HTTP URL must not target a private or local address');
    return;
  }
  if (!localHttp(url)) throw new Error('MCP HTTP URL must use public HTTPS or explicit loopback HTTP');
}

async function assertMcpDestination(raw: string): Promise<void> {
  const url = new URL(raw);
  validateMcpUrl(url);
  // Loopback HTTP is an explicit operator fixture/deployment exception. Every
  // other destination gets the same DNS and private-address checks as browser
  // navigation, repeated immediately before the request.
  if (!localHttp(url)) await assertPublicUrl(url.toString());
}

function record(value: unknown, label: string, max: number): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`);
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > max) throw new Error(`${label} has too many entries`);
  const result: Record<string, string> = {};
  for (const [key, item] of entries) {
    if (!headerName.test(key) || typeof item !== 'string' || item.length > 8_192 || item.includes('\0')) throw new Error(`${label} contains an invalid entry`);
    result[key] = item;
  }
  return result;
}

function toolList(value: unknown, label: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 200 || value.some((item) => typeof item !== 'string' || !toolPattern.test(item))) {
    throw new Error(`${label} must be a bounded array of tool names`);
  }
  return [...new Set(value as string[])];
}

/** Validate operator configuration before any MCP process or connection starts. */
export function validateMcpConfig(value: unknown): McpServerConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('MCP server config must be an object');
  const config = value as Record<string, unknown>;
  const allowed = new Set(['id', 'transport', 'command', 'args', 'cwd', 'env', 'url', 'headers', 'allowTools', 'denyTools', 'timeoutMs']);
  if (Object.keys(config).some((key) => !allowed.has(key))) throw new Error('MCP server config contains an unknown field');
  if (typeof config.id !== 'string' || !idPattern.test(config.id)) throw new Error('Invalid MCP server id');
  if (config.transport !== 'stdio' && config.transport !== 'http') throw new Error('Invalid MCP transport');
  if (config.timeoutMs !== undefined && (!Number.isInteger(config.timeoutMs) || Number(config.timeoutMs) < 1_000 || Number(config.timeoutMs) > 60_000)) {
    throw new Error('MCP timeoutMs must be between 1000 and 60000');
  }
  const allowTools = toolList(config.allowTools, 'allowTools');
  const denyTools = toolList(config.denyTools, 'denyTools');
  if (config.transport === 'stdio') {
    if (typeof config.command !== 'string' || !config.command || config.command.length > 4_096 || config.command.includes('\0')) throw new Error('MCP stdio command is invalid');
    if (config.args !== undefined && (!Array.isArray(config.args) || config.args.length > 100
      || config.args.some((item) => typeof item !== 'string' || item.length > 4_096 || item.includes('\0')))) throw new Error('MCP stdio args are invalid');
    if (config.cwd !== undefined && (typeof config.cwd !== 'string' || !pathIsAbsolute(config.cwd) || config.cwd.includes('\0'))) throw new Error('MCP stdio cwd must be an absolute path');
    if (config.url !== undefined) throw new Error('MCP stdio server cannot have a URL');
    record(config.env, 'MCP environment', 100);
    if (config.headers !== undefined) throw new Error('MCP stdio server cannot have HTTP headers');
  } else {
    if (typeof config.url !== 'string' || config.url.length > 2_000) throw new Error('MCP HTTP URL is invalid');
    let url: URL;
    try { url = new URL(config.url); } catch { throw new Error('MCP HTTP URL is invalid'); }
    validateMcpUrl(url);
    if (config.command !== undefined || config.args !== undefined || config.cwd !== undefined || config.env !== undefined) throw new Error('MCP HTTP server cannot have stdio fields');
    const headers = record(config.headers, 'MCP headers', 50);
    if (Object.keys(headers).some((key) => /^(host|content-length|connection|transfer-encoding)$/i.test(key))) throw new Error('MCP headers contain a forbidden field');
  }
  return { ...config, ...(allowTools ? { allowTools } : {}), ...(denyTools ? { denyTools } : {}) } as unknown as McpServerConfig;
}

function pathIsAbsolute(value: string): boolean {
  return value.startsWith('/');
}

export function parseMcpConfigs(raw: string): McpServerConfig[] {
  if (!raw) return [];
  if (raw.length > 100_000) throw new Error('MUXI_MCP_SERVERS is too large');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('MUXI_MCP_SERVERS must contain valid JSON'); }
  if (!Array.isArray(value) || value.length > 20) throw new Error('MUXI_MCP_SERVERS must be an array of at most 20 servers');
  const ids = new Set<string>();
  return value.map((entry) => {
    const config = validateMcpConfig(entry);
    if (ids.has(config.id)) throw new Error('MCP server ids must be unique');
    ids.add(config.id);
    return config;
  });
}

function killChild(child?: ChildProcess): void {
  if (!child || child.pid == null) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already exited */ } }
}

async function responseText(response: Response, maxBytes = 1_000_000): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (text.length > maxBytes) throw new Error('MCP response was too large');
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('MCP response was too large');
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  return text;
}

function parseJsonRpc(text: string, wanted: number | string): unknown {
  const lines = text.split('\n');
  const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).filter(Boolean);
  const candidates = data.length ? data : [text];
  for (const candidate of candidates) {
    let value: { id?: number | string; result?: unknown; error?: unknown };
    try { value = JSON.parse(candidate); } catch { continue; }
    if (String(value.id) === String(wanted)) {
      if (value.error) throw new Error('MCP server returned an error');
      return value.result;
    }
  }
  throw new Error('MCP server returned no matching JSON-RPC response');
}

export class McpWorker {
  private readonly connections = new Map<string, {
    config: McpServerConfig;
    child?: ChildProcess;
    buffer: string;
    nextId: number;
    pending: Map<number, Pending>;
    starting?: Promise<void>;
    tools?: Map<string, DiscoveredTool>;
    toolsAt?: number;
    sessionId?: string;
  }>();

  private readonly configs: McpServerConfig[];
  constructor(configs: McpServerConfig[]) { this.configs = configs.map(validateMcpConfig); }

  private config(id: string): McpServerConfig {
    const configured = this.configs.find((entry) => entry.id === id);
    if (!configured || !idPattern.test(id)) throw new Error('MCP server is not configured');
    const config = validateMcpConfig(configured);
    if (config.transport === 'stdio' && (!config.command || config.command.includes('\0'))) throw new Error('MCP stdio command is invalid');
    if (config.transport === 'http') validateMcpUrl(new URL(config.url ?? ''));
    return config;
  }

  private connection(config: McpServerConfig) {
    let connection = this.connections.get(config.id);
    if (!connection) {
      connection = { config, buffer: '', nextId: 1, pending: new Map() };
      this.connections.set(config.id, connection);
    }
    return connection;
  }

  private async start(connection: ReturnType<McpWorker['connection']>, deadline = Date.now() + 10_000): Promise<void> {
    if (connection.starting) return connection.starting;
    connection.starting = (async () => {
      const { config } = connection;
      if (config.transport === 'stdio') {
        const child = spawn(config.command!, config.args ?? [], {
          cwd: config.cwd, env: { ...cleanEnv, ...(config.env ?? {}) }, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
        });
        connection.child = child;
        child.stdout.on('data', (chunk: Buffer) => {
          connection.buffer += chunk.toString('utf8');
          if (connection.buffer.length > 1_000_000) {
            connection.buffer = '';
            connection.tools = undefined;
            connection.toolsAt = undefined;
            connection.starting = undefined;
            killChild(child);
            for (const pending of connection.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('MCP stdio response was too large')); }
            connection.pending.clear();
            return;
          }
          const lines = connection.buffer.split('\n');
          connection.buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (!line.trim()) continue;
            let message: { id?: number; error?: unknown; result?: unknown };
            try { message = JSON.parse(line); } catch { continue; }
            if (typeof message.id !== 'number') continue;
            const pending = connection.pending.get(message.id);
            if (!pending) continue;
            connection.pending.delete(message.id);
            clearTimeout(pending.timer);
            if (message.error) pending.reject(new Error('MCP server returned an error'));
            else pending.resolve(message.result);
          }
        });
        const disconnected = (error: Error) => {
          connection.tools = undefined;
          connection.toolsAt = undefined;
          connection.starting = undefined;
          for (const pending of connection.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
          connection.pending.clear();
        };
        // Drain stderr without logging it: server output may contain credentials.
        child.stderr?.on('data', () => {});
        child.once('error', disconnected);
        child.once('exit', () => disconnected(new Error('MCP stdio server exited')));
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('MCP initialization exceeded its deadline');
      const initialized = await this.raw(connection, 'initialize', {
        protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'omux-execution-worker', version: '1' },
      }, remaining);
      if (!initialized || typeof initialized !== 'object' || Array.isArray(initialized)
        || typeof (initialized as { protocolVersion?: unknown }).protocolVersion !== 'string') {
        throw new Error('MCP initialize returned an invalid result');
      }
      const notifyRemaining = deadline - Date.now();
      if (notifyRemaining <= 0) throw new Error('MCP initialization exceeded its deadline');
      await this.notify(connection, 'notifications/initialized', {}, notifyRemaining);
    })().catch((error) => { connection.starting = undefined; throw error; });
    return connection.starting;
  }

  private async raw(connection: ReturnType<McpWorker['connection']>, method: string, params: unknown, timeoutOverride?: number, signal?: AbortSignal): Promise<unknown> {
    const { config } = connection;
    if (signal?.aborted) throw new Error('MCP request was cancelled');
    const id = connection.nextId++;
    const timeoutMs = Math.min(Math.max(timeoutOverride ?? config.timeoutMs ?? 15_000, 100), 60_000);
    if (config.transport === 'stdio') {
      const stdin = connection.child?.stdin;
      if (!connection.child || !stdin || stdin.destroyed) throw new Error('MCP stdio server is not running');
      const request = new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          connection.pending.delete(id);
          connection.tools = undefined;
          connection.toolsAt = undefined;
          connection.starting = undefined;
          killChild(connection.child);
          reject(new Error(`MCP ${method} timed out`));
        }, timeoutMs);
        connection.pending.set(id, { resolve, reject, timer });
        stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (error) => {
          if (error) { clearTimeout(timer); connection.pending.delete(id); reject(error); }
        });
      });
      const abort = () => {
        const pending = connection.pending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        connection.pending.delete(id);
        connection.tools = undefined;
        connection.toolsAt = undefined;
        connection.starting = undefined;
        killChild(connection.child);
        pending.reject(new Error('MCP request was cancelled'));
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      return request.finally(() => signal?.removeEventListener('abort', abort));
    }
    const timeout = AbortSignal.timeout(timeoutMs);
    await assertMcpDestination(config.url!);
    const response = await fetch(config.url!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        ...(connection.sessionId ? { 'Mcp-Session-Id': connection.sessionId, 'MCP-Protocol-Version': '2024-11-05' } : {}),
        ...(config.headers ?? {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    const session = response.headers.get('mcp-session-id');
    if (session) connection.sessionId = session.slice(0, 200);
    if (!response.ok) throw new Error(`MCP HTTP returned ${response.status}`);
    if (response.status === 202) {
      if (response.body) await response.body.cancel().catch(() => {});
      return null;
    }
    return parseJsonRpc(await responseText(response), id);
  }

  private async notify(connection: ReturnType<McpWorker['connection']>, method: string, params: unknown, timeoutOverride?: number): Promise<void> {
    const { config } = connection;
    const timeoutMs = Math.min(Math.max(timeoutOverride ?? config.timeoutMs ?? 15_000, 100), 60_000);
    if (config.transport === 'stdio') {
      connection.child?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
      return;
    }
    await assertMcpDestination(config.url!);
    const response = await fetch(config.url!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        ...(connection.sessionId ? { 'Mcp-Session-Id': connection.sessionId, 'MCP-Protocol-Version': '2024-11-05' } : {}),
        ...(config.headers ?? {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', method, params }), redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    });
    const session = response.headers.get('mcp-session-id');
    if (session) connection.sessionId = session.slice(0, 200);
    if (!response.ok && response.status !== 202) throw new Error(`MCP notification returned ${response.status}`);
    if (response.body) await response.body.cancel().catch(() => {});
  }

  async discover(id: string): Promise<DiscoveredTool[]> {
    const connection = this.connection(this.config(id));
    const deadline = Date.now() + 10_000;
    await this.start(connection, deadline);
    if (connection.tools && connection.toolsAt && Date.now() - connection.toolsAt < 60_000) return [...connection.tools.values()];
    const found = new Map<string, DiscoveredTool>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      if (++pages > 20 || (cursor && cursors.has(cursor))) throw new Error('MCP tool discovery exceeded its pagination limit');
      if (cursor) cursors.add(cursor);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('MCP discovery exceeded its deadline');
      const result = await this.raw(connection, 'tools/list', cursor ? { cursor } : {}, remaining) as { tools?: DiscoveredTool[]; nextCursor?: string } | null;
      if (!result || typeof result !== 'object' || !Array.isArray(result.tools)) throw new Error('MCP tools/list returned an invalid result');
      for (const tool of result.tools) {
        if (!tool || typeof tool.name !== 'string' || !toolPattern.test(tool.name)) continue;
        if (connection.config.denyTools?.includes(tool.name)) continue;
        if (connection.config.allowTools && !connection.config.allowTools.includes(tool.name)) continue;
        if (!tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema)) {
          throw new Error('MCP tools/list returned an invalid tool schema');
        }
        if (found.has(tool.name)) throw new Error('MCP server returned duplicate tool names');
        found.set(tool.name, tool);
      }
      cursor = typeof result.nextCursor === 'string' && result.nextCursor.length <= 2_000 ? result.nextCursor : undefined;
      if (typeof result.nextCursor === 'string' && result.nextCursor.length > 2_000) throw new Error('MCP pagination cursor is too large');
    } while (cursor);
    connection.tools = found;
    connection.toolsAt = Date.now();
    return [...found.values()];
  }

  async catalog(): Promise<Array<{ server: string; name: string; qualifiedName: string; description: string; schema: Record<string, unknown> }>> {
    const groups = await Promise.all(this.configs.map(async (config) => {
      try {
        return (await this.discover(config.id)).map((tool) => ({
          server: config.id, name: tool.name, qualifiedName: `mcp_${config.id}_${tool.name}`,
          description: String(tool.description ?? 'Discovered MCP tool').slice(0, 500), schema: tool.inputSchema ?? { type: 'object' },
        }));
      } catch { return []; }
    }));
    const candidates = groups.flat();
    const counts = new Map<string, number>();
    for (const tool of candidates) counts.set(tool.qualifiedName, (counts.get(tool.qualifiedName) ?? 0) + 1);
    // Underscores are valid in both IDs and tool names. Never expose an
    // ambiguous qualified name that could dispatch to the wrong server.
    return candidates.filter((tool) => counts.get(tool.qualifiedName) === 1);
  }

  async status(): Promise<Array<{ id: string; ready: boolean; tools: number; reason?: string }>> {
    return Promise.all(this.configs.map(async (config) => {
      try {
        const tools = await this.discover(config.id);
        return { id: config.id, ready: true, tools: tools.length };
      } catch { return { id: config.id, ready: false, tools: 0, reason: 'MCP server is unavailable or returned an invalid response.' }; }
    }));
  }

  async call(server: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new Error('MCP request was cancelled');
    if (!toolPattern.test(tool)) throw new Error('Invalid MCP tool name');
    if (!args || typeof args !== 'object' || Array.isArray(args) || stableStringify(args).length > 100_000) throw new Error('MCP arguments are invalid or too large');
    const connection = this.connection(this.config(server));
    const tools = await this.discover(server);
    if (signal?.aborted) throw new Error('MCP request was cancelled');
    const discovered = tools.find((entry) => entry.name === tool);
    if (!discovered) throw new Error('MCP tool was not discovered or is not permitted');
    const bad = validateJsonSchema(discovered.inputSchema, args);
    if (bad) throw new Error(bad);
    const result = await this.raw(connection, 'tools/call', { name: tool, arguments: args }, undefined, signal) as { isError?: boolean; content?: unknown } | null;
    if (signal?.aborted) throw new Error('MCP request was cancelled');
    if (!result || typeof result !== 'object' || result.isError || !Array.isArray(result.content)) {
      throw new Error('MCP tool returned an error or an invalid result');
    }
    const text = stableStringify(result).slice(0, 100_000);
    return { untrusted: true, result: JSON.parse(text) };
  }

  async close(): Promise<void> {
    for (const connection of this.connections.values()) {
      killChild(connection.child);
      for (const pending of connection.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('MCP connection closed')); }
      connection.pending.clear();
    }
    this.connections.clear();
  }
}
