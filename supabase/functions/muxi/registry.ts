// Tool registry for the Muxi gateway. Metadata only: handlers stay in index.ts.
// The model discovers this catalog through list_tools instead of a hardcoded skill list.

export type Risk = 'low' | 'medium' | 'high';
export type Category =
  | 'network' | 'files' | 'memory' | 'tasks' | 'jobs'
  | 'style' | 'google' | 'media' | 'chats' | 'agents' | 'runtime';

export type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: unknown[];
};

export type ToolMeta = {
  name: string;
  category: Category;
  version: string;
  risk: Risk;
  timeoutMs: number;
  retries: number;
  needs?: 'exa' | 'youtube' | 'image' | 'google';
  summary: string;
};

export type Unavailable = {
  id: string;
  category: Category;
  title: string;
  reason: string;
};

export const CATEGORY_LABEL: Record<Category, string> = {
  network: 'Network',
  files: 'Files',
  memory: 'Memory',
  tasks: 'Tasks',
  jobs: 'Automation',
  style: 'Look and feel',
  google: 'Google',
  media: 'Media',
  chats: 'Chats',
  agents: 'Agents',
  runtime: 'Device runtime',
};

export const TOOL_META: ToolMeta[] = [
  { name: 'list_tools', category: 'runtime', version: '1', risk: 'low', timeoutMs: 4_000, retries: 0, summary: 'Live catalog of what Muxi can and cannot run' },
  { name: 'list_agents', category: 'agents', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'Roles saved on this account' },
  { name: 'web_search', category: 'network', version: '1', risk: 'low', timeoutMs: 20_000, retries: 1, needs: 'exa', summary: 'Search the public web' },
  { name: 'youtube_search', category: 'media', version: '1', risk: 'low', timeoutMs: 15_000, retries: 1, needs: 'youtube', summary: 'Find YouTube videos' },
  { name: 'read_url', category: 'network', version: '1', risk: 'low', timeoutMs: 20_000, retries: 1, summary: 'Read a public https page' },
  { name: 'threat_lookup', category: 'network', version: '1', risk: 'low', timeoutMs: 15_000, retries: 1, summary: 'Public IP, domain or URL threat intel' },
  { name: 'generate_image', category: 'media', version: '1', risk: 'low', timeoutMs: 40_000, retries: 0, needs: 'image', summary: 'Draw a picture into private files' },
  { name: 'propose_memory', category: 'memory', version: '1', risk: 'medium', timeoutMs: 8_000, retries: 0, summary: 'Ask to save a fact (needs your tap)' },
  { name: 'list_memories', category: 'memory', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'Read saved memories' },
  { name: 'update_memory', category: 'memory', version: '1', risk: 'medium', timeoutMs: 8_000, retries: 0, summary: 'Edit or pin a memory' },
  { name: 'forget_memory', category: 'memory', version: '1', risk: 'high', timeoutMs: 8_000, retries: 0, summary: 'Delete one memory' },
  { name: 'create_task', category: 'tasks', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'Add a to-do' },
  { name: 'list_tasks', category: 'tasks', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'Read the task list' },
  { name: 'update_task', category: 'tasks', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'Rename or complete a task' },
  { name: 'delete_task', category: 'tasks', version: '1', risk: 'high', timeoutMs: 8_000, retries: 0, summary: 'Delete a task' },
  { name: 'create_job', category: 'jobs', version: '1', risk: 'medium', timeoutMs: 8_000, retries: 0, summary: 'Schedule a repeating job' },
  { name: 'list_jobs', category: 'jobs', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'List scheduled jobs' },
  { name: 'update_job', category: 'jobs', version: '1', risk: 'medium', timeoutMs: 8_000, retries: 0, summary: 'Change or pause a job' },
  { name: 'delete_job', category: 'jobs', version: '1', risk: 'high', timeoutMs: 8_000, retries: 0, summary: 'Remove a scheduled job' },
  { name: 'list_files', category: 'files', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'List pictures and documents you stored' },
  { name: 'list_chats', category: 'chats', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'List chat sessions' },
  { name: 'rename_chat', category: 'chats', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'Rename or pin a chat' },
  { name: 'set_style', category: 'style', version: '1', risk: 'low', timeoutMs: 8_000, retries: 0, summary: 'Theme, personality, mood or live voice' },
  { name: 'google_calendar', category: 'google', version: '1', risk: 'low', timeoutMs: 15_000, retries: 1, needs: 'google', summary: 'Read upcoming Calendar events' },
  { name: 'google_gmail', category: 'google', version: '1', risk: 'low', timeoutMs: 15_000, retries: 1, needs: 'google', summary: 'List recent Gmail' },
  { name: 'google_drive', category: 'google', version: '1', risk: 'low', timeoutMs: 15_000, retries: 1, needs: 'google', summary: 'List recent Drive files' },
  { name: 'google_sheets', category: 'google', version: '1', risk: 'low', timeoutMs: 15_000, retries: 1, needs: 'google', summary: 'List Google Sheets' },
];

/** Capabilities this runtime cannot host. Listed so Muxi can refuse them honestly. */
export const UNAVAILABLE: Unavailable[] = [
  { id: 'os_shell', category: 'runtime', title: 'Operating-system shell', reason: 'Muxi runs in a hosted gateway, not a shell on this device. It cannot run terminal commands here.' },
  { id: 'android_adb', category: 'runtime', title: 'Android device control', reason: 'Muxi is the app on this phone. It cannot ADB into the OS or other devices.' },
  { id: 'browser_automation', category: 'network', title: 'Browser automation', reason: 'Playwright is not in this runtime. Use web search and read_url for the public web.' },
  { id: 'git_host', category: 'runtime', title: 'Git host operations', reason: 'Muxi has no repository checkout. It can write code in chat; it cannot push to your remotes.' },
  { id: 'sms', category: 'google', title: 'SMS', reason: 'Muxi cannot send text messages from your number.' },
  { id: 'process_monitor', category: 'runtime', title: 'Process and system monitors', reason: 'The gateway cannot see CPU, memory or other apps on this device.' },
];

export function disabledSet(prefs: { disabledTools?: unknown } | null | undefined): Set<string> {
  const raw = prefs?.disabledTools;
  return new Set(Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string' && n.length > 0) : []);
}

export function validateArgs(schema: JsonSchema | undefined, args: Record<string, unknown>): string | null {
  if (!schema || typeof args !== 'object' || args == null || Array.isArray(args)) return schema ? 'Arguments must be an object' : null;
  for (const key of schema.required ?? []) {
    const v = args[key];
    if (v == null || v === '') return `Missing ${key}`;
  }
  for (const [key, spec] of Object.entries(schema.properties ?? {})) {
    if (!(key in args) || args[key] == null) continue;
    const v = args[key];
    if (spec.enum && !spec.enum.includes(v)) return `Invalid ${key}`;
    if (spec.type === 'string' && typeof v !== 'string') return `${key} must be text`;
    if (spec.type === 'integer' && !Number.isInteger(Number(v))) return `${key} must be a whole number`;
    if (spec.type === 'boolean' && typeof v !== 'boolean') return `${key} must be true or false`;
  }
  return null;
}

export function catalog(opts: {
  google: boolean; draw: boolean; search: boolean; youtube: boolean; disabled: string[];
}) {
  const off = new Set(opts.disabled);
  const health = (meta: ToolMeta): 'ready' | 'needs_setup' | 'off' => {
    if (off.has(meta.name)) return 'off';
    if (meta.needs === 'exa' && !opts.search) return 'needs_setup';
    if (meta.needs === 'youtube' && !opts.youtube) return 'needs_setup';
    if (meta.needs === 'image' && !opts.draw) return 'needs_setup';
    if (meta.needs === 'google' && !opts.google) return 'needs_setup';
    return 'ready';
  };
  return {
    version: '1',
    available: TOOL_META.map((meta) => ({
      name: meta.name,
      category: meta.category,
      label: CATEGORY_LABEL[meta.category],
      version: meta.version,
      risk: meta.risk,
      summary: meta.summary,
      status: health(meta),
    })),
    unavailable: UNAVAILABLE,
  };
}
