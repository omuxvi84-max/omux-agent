import { GATEWAY_URL, SUPABASE_ANON_KEY } from './config';
import { supabase } from './supabase';
import type { Attachment, Message, Prefs, StoredFile } from './types';

const BUCKET = 'omux-user-files';
export const MAX_FILE_BYTES = 12 * 1024 * 1024;
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf',
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
};
export const FILE_ACCEPT = [...Object.keys(TYPES).map((e) => `.${e}`), ...new Set(Object.values(TYPES))].join(',');

const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Unwraps a Supabase result, turning its error into an exception. */
export function ok<T>({ data, error }: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (error) throw new Error(error.message);
  return data as NonNullable<T>;
}

export async function userId(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Please sign in again.');
  return data.session.user.id;
}

async function gateway(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('Please sign in again.');
  let res: Response;
  try {
    res = await fetch(`${GATEWAY_URL}/${path}`, {
      method, signal, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: `Bearer ${data.session.access_token}`, apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error('Muxi could not be reached. Check your connection and try again.');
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
};

export async function streamChat(request: ChatRequest, onEvent: (e: ChatEvent) => void, signal: AbortSignal) {
  const res = await gateway('chat', 'POST', { ...request, timezone: timezone() }, signal);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const event = JSON.parse(line.slice(5)) as ChatEvent;
      finished ||= event.type === 'done' || event.type === 'error';
      onEvent(event);
    }
  }
  if (!finished) throw new Error('The connection dropped before Muxi finished.');
}

export async function googleStatus() {
  return (await (await gateway('google-status', 'GET')).json()) as { connected: boolean; connection: { email: string; scopes: string[] } | null };
}
export async function googleStart() {
  return (await (await gateway('google-start', 'GET')).json()) as { url: string };
}
export async function googleDisconnect() { await gateway('google-disconnect', 'POST', {}); }
export async function requestLiveToken(body: { language: string; conversationId?: string; agentId?: string | null; handle?: string }) {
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
  const path = `${owner}/${crypto.randomUUID()}.${extension.replace(/[^a-z0-9]/g, '') || 'bin'}`;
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
export async function removeFile(file: StoredFile) {
  ok(await supabase.storage.from(BUCKET).remove([file.object_path]));
  ok(await supabase.from('stored_files').delete().eq('id', file.id).select());
}

export async function savePrefs(patch: Prefs) {
  const id = await userId();
  // Merge with what is stored so settings changed on another device survive.
  const { data, error } = await supabase.from('preferences').select('tools').eq('user_id', id).maybeSingle();
  if (error) throw new Error(error.message);
  ok(await supabase.from('preferences').upsert({ user_id: id, tools: { ...data?.tools, ...patch } }).select());
}

/** Stores one spoken exchange. Returns the conversation it went into. */
export async function saveSpoken(conversationId: string | null, agentId: string | null, user: string, muxi: string): Promise<string> {
  const id = await userId();
  const conversation = conversationId ?? ok(await supabase.from('conversations')
    .insert({ user_id: id, title: (user || 'Voice chat').slice(0, 60), agent_id: agentId }).select('id').single()).id as string;
  // One at a time, so the database sequence matches the order it was said.
  for (const [role, content] of [['user', user], ['assistant', muxi]]) {
    if (content) ok(await supabase.from('messages').insert({ conversation_id: conversation, user_id: id, role, content, status: 'complete', metadata: { voice: true } }).select('id'));
  }
  return conversation;
}
