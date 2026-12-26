import type { JsonSchema } from '../supabase/functions/muxi/registry';

export type WorkerToolName =
  | 'worker_shell' | 'worker_python' | 'worker_node' | 'worker_files'
  | 'worker_git' | 'worker_process' | 'worker_orchestrate'
  | 'browser_automation' | 'android_execute' | 'mcp_call';

export type WorkerToolDefinition = {
  name: WorkerToolName;
  category: 'runtime' | 'files' | 'network' | 'google';
  label: string;
  version: string;
  risk: 'low' | 'medium' | 'high';
  timeoutMs: number;
  retries: number;
  summary: string;
  schema: JsonSchema;
};

const object = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: 'object', properties, required,
});
const text = (description?: string): JsonSchema => ({ type: 'string', ...(description ? { description } : {}) });
const integer = (): JsonSchema => ({ type: 'integer' });
const boolean = (): JsonSchema => ({ type: 'boolean' });

/** Metadata is shared with the gateway; handlers remain in the worker. */
export const WORKER_TOOL_DEFINITIONS: WorkerToolDefinition[] = [
  {
    name: 'worker_shell', category: 'runtime', label: 'Cloud execution', version: '1', risk: 'high', timeoutMs: 30_000, retries: 0,
    summary: 'Run a terminal command in an isolated Linux worker workspace',
    schema: object({ command: text('Command to run; never include secrets'), cwd: text('Optional relative workspace directory') }, ['command']),
  },
  {
    name: 'worker_python', category: 'runtime', label: 'Cloud execution', version: '1', risk: 'high', timeoutMs: 30_000, retries: 0,
    summary: 'Run Python in an isolated worker workspace',
    schema: object({ code: text('Python source code'), cwd: text('Optional relative workspace directory') }, ['code']),
  },
  {
    name: 'worker_node', category: 'runtime', label: 'Cloud execution', version: '1', risk: 'high', timeoutMs: 30_000, retries: 0,
    summary: 'Run Node.js in an isolated worker workspace',
    schema: object({ code: text('JavaScript source code'), cwd: text('Optional relative workspace directory') }, ['code']),
  },
  {
    name: 'worker_files', category: 'files', label: 'Cloud execution', version: '1', risk: 'medium', timeoutMs: 15_000, retries: 0,
    summary: 'Read, list, write or remove files in the worker workspace',
    schema: object({
      action: { type: 'string', enum: ['read', 'write', 'list', 'mkdir', 'delete', 'stat'] },
      path: text('Relative path inside the worker workspace'), content: text('Text to write'),
      encoding: { type: 'string', enum: ['utf8', 'base64'] }, recursive: boolean(),
    }, ['action', 'path']),
  },
  {
    name: 'worker_git', category: 'files', label: 'Cloud execution', version: '1', risk: 'high', timeoutMs: 30_000, retries: 0,
    summary: 'Run Git in the isolated workspace; remote operations need network and approval',
    schema: object({
      action: { type: 'string', enum: ['status', 'log', 'diff', 'rev-parse', 'init', 'add', 'commit', 'checkout', 'branch', 'clone', 'pull', 'push'] },
      path: text('Repository path relative to the workspace'), args: { type: 'array' }, url: text('Public repository URL'),
    }, ['action']),
  },
  {
    name: 'worker_process', category: 'runtime', label: 'Cloud execution', version: '1', risk: 'medium', timeoutMs: 8_000, retries: 0,
    summary: 'List or cancel processes started by this worker',
    schema: object({ action: { type: 'string', enum: ['list', 'kill'] }, id: text('Execution id') }, ['action']),
  },
  {
    name: 'worker_orchestrate', category: 'runtime', label: 'Cloud execution', version: '1', risk: 'high', timeoutMs: 90_000, retries: 0,
    summary: 'Run a verified sequence of worker steps, with safe parallel read-only steps',
    schema: object({ steps: { type: 'array' }, mode: { type: 'string', enum: ['sequential', 'parallel'] } }, ['steps']),
  },
  {
    name: 'browser_automation', category: 'network', label: 'Browser worker', version: '1', risk: 'high', timeoutMs: 45_000, retries: 0,
    summary: 'Navigate, interact, capture screenshots and transfer files with Playwright',
    schema: object({
      action: { type: 'string', enum: ['navigate', 'click', 'fill', 'select', 'check', 'upload', 'download', 'screenshot', 'content', 'authenticate', 'close'] },
      sessionId: text('Browser session id'), url: text('Public http(s) URL'), selector: text('CSS selector'),
      text: text('Form value; password values must use credentialRef'), value: text('Select value'),
      credentialRef: text('Encrypted credential id, never a password'), path: text('Workspace file path'),
      username: text('Username for a credential-reference login'), passwordSelector: text('Password input selector'),
      submit: text('Submit selector for authenticate'), successSelector: text('Required post-login element for authenticate'), checked: boolean(), waitForDownload: boolean(),
    }, ['action']),
  },
  {
    name: 'android_execute', category: 'runtime', label: 'Android worker', version: '1', risk: 'high', timeoutMs: 30_000, retries: 0,
    summary: 'Use an authorized ADB device for screen, UI, input and file operations',
    schema: object({
      action: { type: 'string', enum: ['devices', 'screen', 'tap', 'swipe', 'text', 'pull', 'push'] },
      serial: text('Authorized Android device serial'), x: integer(), y: integer(), x2: integer(), y2: integer(),
      duration: integer(), text: text('Text to enter'), path: text('Device or workspace path'),
      destination: text('Workspace destination'), hierarchical: boolean(),
    }, ['action']),
  },
  {
    name: 'mcp_call', category: 'network', label: 'MCP tools', version: '1', risk: 'medium', timeoutMs: 30_000, retries: 0,
    summary: 'Call a discovered MCP tool after schema and permission checks',
    schema: object({ server: text('Configured MCP server id'), tool: text('Discovered MCP tool name'), arguments: { type: 'object' } }, ['server', 'tool']),
  },
];

export const WORKER_TOOL_BY_NAME = new Map(WORKER_TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

export function isWorkerTool(name: string): name is WorkerToolName {
  return WORKER_TOOL_BY_NAME.has(name as WorkerToolName);
}

export type WorkerHealth = {
  sandbox?: { linux?: boolean; shell?: boolean; python?: boolean; node?: boolean; git?: boolean };
  browser?: { enabled?: boolean; ready?: boolean };
  android?: { enabled?: boolean; ready?: boolean };
  mcp?: Array<{ id?: string; ready?: boolean }>;
};

/** Shared readiness rule used by both the gateway catalog and worker heartbeats. */
export function workerToolReady(name: string, health: WorkerHealth, server?: string): boolean {
  const sandbox = health.sandbox ?? {};
  if (name === 'worker_shell') return sandbox.linux === true && sandbox.shell === true;
  if (name === 'worker_python') return sandbox.python === true;
  if (name === 'worker_node') return sandbox.node === true;
  if (['worker_files', 'worker_process', 'worker_orchestrate'].includes(name)) return sandbox.linux === true;
  if (name === 'worker_git') return sandbox.linux === true && sandbox.git === true;
  if (name === 'browser_automation') return health.browser?.enabled === true && health.browser.ready === true;
  if (name === 'android_execute') return health.android?.enabled === true && health.android.ready === true;
  if (name === 'mcp_call') return Boolean(health.mcp?.some((entry) => entry.ready));
  if (name.startsWith('mcp_')) return Boolean(health.mcp?.some((entry) => entry.ready && (!server || entry.id === server)));
  return false;
}

export function isReadOnly(tool: WorkerToolName, args: Record<string, unknown>): boolean {
  if (tool === 'worker_files') return args.action === 'read' || args.action === 'list' || args.action === 'stat';
  if (tool === 'worker_git') return ['status', 'log', 'diff', 'rev-parse'].includes(String(args.action));
  if (tool === 'worker_process') return args.action === 'list';
  if (tool === 'browser_automation') return args.action === 'content';
  if (tool === 'android_execute') return args.action === 'devices';
  if (tool === 'mcp_call') return false;
  return false;
}

/** Sensitive operations never run without an approved, owner-scoped approval row. */
export function requiresApproval(tool: WorkerToolName, args: Record<string, unknown>): boolean {
  return !isReadOnly(tool, args);
}

export function validateToolArgs(tool: WorkerToolDefinition, args: Record<string, unknown>): string | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Arguments must be an object';
  for (const key of tool.schema.required ?? []) {
    if (args[key] == null || args[key] === '') return `Missing ${key}`;
  }
  const properties = tool.schema.properties ?? {};
  for (const key of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(properties, key)) return `Unknown argument ${key}`;
  }
  for (const [key, spec] of Object.entries(properties)) {
    if (!(key in args)) continue;
    const value = args[key];
    if (spec.enum && !spec.enum.includes(value)) return `Invalid ${key}`;
    if (spec.type === 'string' && typeof value !== 'string') return `${key} must be text`;
    if (spec.type === 'integer' && !Number.isInteger(value)) return `${key} must be a whole number`;
    if (spec.type === 'boolean' && typeof value !== 'boolean') return `${key} must be true or false`;
    if (spec.type === 'array' && !Array.isArray(value)) return `${key} must be an array`;
    if (spec.type === 'object' && (!value || typeof value !== 'object' || Array.isArray(value))) return `${key} must be an object`;
  }
  if (typeof args.command === 'string' && (args.command.length > 12_000 || args.command.includes('\0'))) return 'Invalid command';
  if (typeof args.code === 'string' && (args.code.length > 100_000 || args.code.includes('\0'))) return 'Invalid code';
  if (typeof args.text === 'string' && args.text.length > 100_000) return 'Text is too large';
  return null;
}
