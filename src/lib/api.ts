import { GATEWAY_URL, SUPABASE_ANON_KEY } from './config';
import { uid } from './id';
import { supabase } from './supabase';
import type { Attachment, Message, ModelProvider, Prefs, Profile, StoredFile } from './types';

const BUCKET = 'omux-user-files';
export const MAX_FILE_BYTES = 12 * 1024 * 1024;
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
};
export const FILE_ACCEPT = [...Object.keys(TYPES).map((e) => `.${e}`), ...new Set(Object.values(TYPES))].join(',');

const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const MODELS_STORE = 'muxi.models.v1';
const MODELS_FRESH_MS = 120_000;
const MODELS_STALE_MS = 1_800_000;

type ModelsCache = { at: number; providers: ModelProvider[] };
let modelsMem: ModelsCache | null = null;
let modelsWait: Promise<ModelProvider[]> | null = null;

function asProviders(raw: unknown): ModelProvider[] {
  if (!raw || typeof raw !== 'object') return [];
  const list = (raw as { providers?: unknown }).providers;
  if (!Array.isArray(list)) return [];
  return list.filter((p): p is ModelProvider => Boolean(
    p && typeof p === 'object' && typeof (p as ModelProvider).id === 'string'
    && typeof (p as ModelProvider).label === 'string' && Array.isArray((p as ModelProvider).models),
  ));
}

function readModelsCache(): ModelsCache | null {
  if (modelsMem) return modelsMem;
  try {
    const parsed = JSON.parse(sessionStorage.getItem(MODELS_STORE) ?? '') as ModelsCache;
    const providers = asProviders(parsed);
    if (!providers.length || !Number.isFinite(parsed.at)) return null;
    modelsMem = { at: parsed.at, providers };
    return modelsMem;
  } catch { return null; }
}

function writeModelsCache(providers: ModelProvider[]) {
  modelsMem = { at: Date.now(), providers };
  try { sessionStorage.setItem(MODELS_STORE, JSON.stringify(modelsMem)); } catch { /* private mode */ }
}

export function peekModels(): ModelProvider[] {
  return readModelsCache()?.providers ?? [];
}

let sessionCache: { token: string; user: string; until: number } | null = null;
supabase.auth.onAuthStateChange((_event, session) => {
  if (!session?.access_token || !session.user?.id) {
    sessionCache = null;
    modelsMem = null;
    modelsWait = null;
    try { sessionStorage.removeItem(MODELS_STORE); } catch { /* private mode */ }
    return;
  }
  sessionCache = { token: session.access_token, user: session.user.id, until: (session.expires_at ?? 0) * 1000 };
});

async function session(): Promise<{ token: string; user: string }> {
  if (sessionCache && sessionCache.until > Date.now() + 15_000) return sessionCache;
  const { data } = await supabase.auth.getSession();
  if (!data.session?.access_token || !data.session.user?.id) throw new Error('Please sign in again.');
  sessionCache = { token: data.session.access_token, user: data.session.user.id, until: (data.session.expires_at ?? 0) * 1000 };
  return sessionCache;
}

/** Unwraps a Supabase result, turning its error into an exception. */
export function ok<T>({ data, error }: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (error) throw new Error(error.message);
  return data as NonNullable<T>;
}

export async function userId(): Promise<string> {
  return (await session()).user;
}

export async function accessToken(): Promise<string> {
  return (await session()).token;
}

async function gateway(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const { token } = await session();
  const timed = signal ?? (path === 'chat' ? undefined : AbortSignal.timeout(path === 'live' ? 20_000 : 15_000));
  const send = () => fetch(`${GATEWAY_URL}/${path}`, {
    method, signal: timed, body: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
  });
  let res: Response;
  try {
    res = await send();
    if (res.status === 503) {
      await new Promise((r) => setTimeout(r, 400));
      res = await send();
    }
  } catch (e) {
    if (timed?.aborted && signal?.aborted) throw e;
    try { res = await send(); }
    catch (again) {
      if (timed?.aborted && signal?.aborted) throw again;
      throw new Error('Muxi could not be reached. Check your connection and try again.');
    }
  }
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? 'Something went wrong. Please try again.');
  return res;
}

// Older rows store metadata in other shapes; bring every row to one.
export function normalise(row: any): Message {
  const meta = row.metadata && !Array.isArray(row.metadata) ? row.metadata : {};
  return {
    ...row, content: row.content ?? '', attachments: Array.isArray(row.attachments) ? row.attachments : [],
    metadata: {
      sources: Array.isArray(meta.sources) ? meta.sources.filter((s: any) => /^https?:\/\//.test(s?.url)) : [],
      tools: Array.isArray(meta.tools) ? meta.tools : [], stopped: Boolean(meta.stopped),
      videos: Array.isArray(meta.videos) ? meta.videos.filter((v: any) => /^[\w-]{6,20}$/.test(v?.id) && /^https:\/\/www\.youtube\.com\/watch\?v=/.test(v?.url)) : [],
      images: Array.isArray(meta.images) ? meta.images.filter((v: any) => typeof v?.id === 'string' && /^[0-9a-f-]{36}$/i.test(v.id)).map((v: any) => ({
        id: v.id, alt: String(v.alt ?? 'Generated image').slice(0, 160),
        ...(typeof v.url === 'string' && /^https:\/\//i.test(v.url) ? { url: v.url } : {}),
      })) : [],
    },
  };
}

export type ChatEvent =
  | { type: 'ready'; conversationId: string; userMessage: any; assistantMessage: any }
  | { type: 'status'; text: string }
  | { type: 'tool'; name: string; status: string; summary: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; message: any }
  | { type: 'error'; error: string; message: any };

export type ChatRequest = {
  content?: string; conversationId?: string; messageId?: string; agentId?: string | null;
  attachments?: Attachment[]; think?: boolean; search?: boolean; regenerate?: boolean;
  model?: { provider: string; id: string } | null;
};

export async function listModels(): Promise<{ providers: ModelProvider[] }> {
  const cached = readModelsCache();
  const now = Date.now();
  if (cached && now - cached.at < MODELS_FRESH_MS) return { providers: cached.providers };
  if (!modelsWait) {
    modelsWait = gateway('models', 'GET').then(async (res) => {
      const providers = asProviders(await res.json());
      if (providers.length) writeModelsCache(providers);
      return providers;
    }).finally(() => { modelsWait = null; });
  }
  if (cached && now - cached.at < MODELS_STALE_MS) return { providers: cached.providers };
  return { providers: await modelsWait };
}

export function prefetchModels() {
  void listModels().catch(() => {});
}

export type ToolCatalog = {
  version: string;
  available: { name: string; category: string; label: string; version: string; risk: string; summary: string; status: string }[];
  unavailable: { id: string; category: string; title: string; reason: string }[];
  workers?: Array<Record<string, unknown>>;
  mcp?: Array<Record<string, unknown>>;
};

export async function listTools(): Promise<ToolCatalog> {
  const body = await (await gateway('tools', 'GET')).json();
  const available = Array.isArray(body?.available) ? body.available : [];
  const unavailable = Array.isArray(body?.unavailable) ? body.unavailable : [];
  return {
    version: typeof body?.version === 'string' ? body.version : '1', available, unavailable,
    workers: Array.isArray(body?.workers) ? body.workers : [], mcp: Array.isArray(body?.mcp) ? body.mcp : [],
  };
}

export async function tickJobs(): Promise<{ ran: number }> {
  try {
    const res = await gateway('jobs-tick', 'POST', {});
    const body = await res.json().catch(() => null);
    return { ran: Number(body?.ran) || 0 };
  } catch {
    return { ran: 0 };
  }
}

export async function streamChat(request: ChatRequest, onEvent: (e: ChatEvent) => void, signal: AbortSignal) {
  const res = await gateway('chat', 'POST', { ...request, timezone: timezone() }, signal);
  if (!res.body) throw new Error('Muxi could not be reached. Check your connection and try again.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  const take = (line: string) => {
    if (!line.startsWith('data:')) return;
    let event: ChatEvent;
    try { event = JSON.parse(line.slice(5)) as ChatEvent; } catch { return; }
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
    finished ||= event.type === 'done' || event.type === 'error';
    onEvent(event);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) take(line);
  }
  take(buffer + decoder.decode());
  if (!finished) throw new Error('The connection dropped before Muxi finished.');
}

export async function googleStatus() {
  return (await (await gateway('google-status', 'GET')).json()) as { connected: boolean; connection: { email: string; scopes: string[] } | null };
}
export async function googleStart() {
  return (await (await gateway('google-start', 'GET')).json()) as { url: string };
}
export async function googleDisconnect() {
  await gateway('google', 'DELETE');
}
export async function requestLiveToken(body: { language: string; conversationId?: string; agentId?: string | null; handle?: string; voice?: string }) {
  return (await (await gateway('live', 'POST', { ...body, timezone: timezone() })).json()) as { token: string; model: string };
}

export async function deleteAccount(password: string) {
  await gateway('account', 'DELETE', { confirm: 'DELETE', password });
  await supabase.auth.signOut({ scope: 'local' });
}

/** Downloads a complete JSON copy of the signed-in user's data. */
export async function exportData(): Promise<void> {
  const res = await gateway('export', 'GET');
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `muxi-export-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file], title: 'Muxi data export' });
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Privacy control: remove every chat and its messages (messages cascade). */
export async function deleteAllChats(): Promise<void> {
  const id = await userId();
  ok(await supabase.from('conversations').delete().eq('user_id', id).select());
}

/** Privacy control: forget everything Muxi remembers about the user. */
export async function clearMemories(): Promise<void> {
  const id = await userId();
  ok(await supabase.from('memories').delete().eq('user_id', id).select());
}

export async function upload(file: File): Promise<Attachment> {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  // Android file pickers often leave the type empty.
  const type = Object.values(TYPES).includes(file.type) ? file.type : TYPES[extension];
  if (!type) throw new Error(`${file.name}: use an image, PDF, text, Markdown, CSV or JSON file.`);
  if (!file.size) throw new Error(`${file.name} is empty.`);
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 12 MB.`);
  const owner = await userId();
  const path = `${owner}/${uid()}.${extension.replace(/[^a-z0-9]/g, '') || 'bin'}`;
  ok(await supabase.storage.from(BUCKET).upload(path, file, { contentType: type }));
  const { data, error } = await supabase.from('stored_files')
    .insert({ owner_id: owner, object_path: path, original_filename: file.name.slice(-255), content_type: type, file_size: file.size }).select('id').single();
  if (error) {
    await supabase.storage.from(BUCKET).remove([path]);
    throw new Error(`${file.name} could not be saved. Please try again.`);
  }
  return { id: data.id, name: file.name, type };
}
export async function openFile(path: string) {
  return ok(await supabase.storage.from(BUCKET).createSignedUrl(path, 300)).signedUrl;
}
const previewCache = new Map<string, string>();
export async function previewAttachment(id: string): Promise<string | null> {
  const hit = previewCache.get(id);
  if (hit) return hit;
  const row = ok(await supabase.from('stored_files').select('object_path,content_type').eq('id', id).maybeSingle());
  if (!row || !String(row.content_type).startsWith('image/')) return null;
  const url = await openFile(row.object_path);
  previewCache.set(id, url);
  return url;
}
export async function removeFile(file: StoredFile) {
  ok(await supabase.storage.from(BUCKET).remove([file.object_path]));
  ok(await supabase.from('stored_files').delete().eq('id', file.id).select());
}

let prefsWrite: Promise<void> = Promise.resolve();

export async function savePrefs(patch: Prefs) {
  const write = async () => {
    const id = await userId();
    // Read-then-write in a queue so a mood tap cannot clobber a theme tap.
    const { data, error } = await supabase.from('preferences').select('tools').eq('user_id', id).maybeSingle();
    if (error) throw new Error(error.message);
    const stored = data?.tools && typeof data.tools === 'object' && !Array.isArray(data.tools) ? data.tools : {};
    const appearance = patch.appearance
      ? { ...(stored.appearance && typeof stored.appearance === 'object' ? stored.appearance : {}), ...patch.appearance }
      : stored.appearance;
    ok(await supabase.from('preferences').upsert({ user_id: id, tools: { ...stored, ...patch, ...(patch.appearance ? { appearance } : {}) } }).select());
  };
  const queued = prefsWrite.then(write, write);
  prefsWrite = queued.then(() => undefined, () => undefined);
  return queued;
}

/** Stores one spoken exchange. Returns the conversation it went into. */
export async function saveSpoken(conversationId: string | null, agentId: string | null, user: string, muxi: string): Promise<string> {
  const id = await userId();
  let conversation = conversationId;
  if (!conversation) {
    const row = ok(await supabase.from('conversations')
      .insert({ user_id: id, title: (user || 'Voice chat').slice(0, 60), agent_id: agentId }).select('id').single());
    if (!row?.id) throw new Error('The voice chat could not be saved.');
    conversation = row.id as string;
  }
  // One at a time, so the database sequence matches the order it was said.
  for (const [role, content] of [['user', user], ['assistant', muxi]]) {
    if (content) ok(await supabase.from('messages').insert({ conversation_id: conversation, user_id: id, role, content, status: 'complete', metadata: { voice: true } }).select('id'));
  }
  return conversation;
}

/* ---------- Notifications ---------- */

export async function listNotifications(limit = 100) {
  const data = ok(await supabase.from('notifications')
    .select('id,type,title,body,data,read_at,created_at')
    .order('created_at', { ascending: false }).limit(limit));
  return Array.isArray(data) ? data : [];
}

export async function markNotificationRead(id: string) {
  return ok(await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id).select('id,read_at'));
}

export async function markAllNotificationsRead() {
  const id = await userId();
  return ok(await supabase.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', id).is('read_at', null).select('id'));
}

export async function deleteNotification(id: string) {
  return ok(await supabase.from('notifications').delete().eq('id', id).select('id'));
}

export async function clearNotifications() {
  const id = await userId();
  return ok(await supabase.from('notifications').delete().eq('user_id', id).select('id'));
}

/* ---------- Support ---------- */

export async function listSupportTickets() {
  const data = ok(await supabase.from('support_tickets')
    .select('id,subject,category,message,status,priority,created_at,updated_at')
    .order('created_at', { ascending: false }).limit(100));
  return Array.isArray(data) ? data : [];
}

export async function createSupportTicket(input: { subject: string; category: string; message: string; priority?: string }) {
  const id = await userId();
  return ok(await supabase.from('support_tickets').insert({
    user_id: id,
    subject: input.subject.trim().slice(0, 160),
    category: input.category,
    message: input.message.trim().slice(0, 4000),
    priority: input.priority ?? 'normal',
  }).select('id,subject,category,message,status,priority,created_at,updated_at').single());
}

/* ---------- Profile ---------- */

export async function getProfile(): Promise<Profile | null> {
  const id = await userId();
  const { data, error } = await supabase.from('profiles')
    .select('user_id,display_name,username,avatar_url,bio,timezone,locale,onboarded_at')
    .eq('user_id', id).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as Profile | null) ?? null;
}

export async function saveProfile(patch: Partial<Omit<Profile, 'user_id'>>) {
  const id = await userId();
  const clean: Record<string, unknown> = { user_id: id };
  if (patch.display_name !== undefined) clean.display_name = patch.display_name?.trim().slice(0, 100) || null;
  if (patch.username !== undefined) clean.username = patch.username?.trim().toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 30) || null;
  if (patch.avatar_url !== undefined) clean.avatar_url = patch.avatar_url;
  if (patch.bio !== undefined) clean.bio = patch.bio.slice(0, 500);
  if (patch.timezone !== undefined) clean.timezone = patch.timezone.slice(0, 60);
  if (patch.locale !== undefined) clean.locale = patch.locale.slice(0, 10);
  if (patch.onboarded_at !== undefined) clean.onboarded_at = patch.onboarded_at;
  const { data, error } = await supabase.from('profiles').upsert(clean).select('user_id,display_name,username,avatar_url,bio,timezone,locale,onboarded_at').single();
  if (error) {
    if (/username|duplicate|unique/i.test(error.message)) throw new Error('That username is already taken.');
    throw new Error(error.message);
  }
  if (!data) throw new Error('Profile could not be saved.');
  return data as Profile;
}

const AVATAR_BUCKET = 'omux-avatars';
export async function uploadAvatar(file: File): Promise<string> {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  const fromName = ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as Record<string, string>)[extension];
  const type = ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ? file.type : fromName ?? '';
  if (!type) throw new Error('Use a JPG, PNG or WebP image.');
  if (file.size > 2 * 1024 * 1024) throw new Error('That image is larger than 2 MB.');
  const id = await userId();
  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg';
  const path = `${id}/avatar-${Date.now()}.${ext}`;
  ok(await supabase.storage.from(AVATAR_BUCKET).upload(path, file, { contentType: type, upsert: true }));
  const { data } = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

export async function removeAvatar() {
  const id = await userId();
  const { data } = await supabase.storage.from(AVATAR_BUCKET).list(id);
  if (data?.length) await supabase.storage.from(AVATAR_BUCKET).remove(data.map((f) => `${id}/${f.name}`));
  return saveProfile({ avatar_url: null });
}

/* ---------- Onboarding ---------- */

export async function completeOnboarding(input: { displayName: string; personality: string; timezone: string }) {
  await saveProfile({ display_name: input.displayName, timezone: input.timezone, onboarded_at: new Date().toISOString() });
  await savePrefs({ personality: input.personality, onboardingDone: true });
}
