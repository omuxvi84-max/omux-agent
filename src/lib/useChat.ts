import { useCallback, useEffect, useRef, useState } from 'react';
import { normalise, saveSpoken, streamChat, type ChatRequest } from './api';
import { uid } from './id';
import { supabase } from './supabase';
import type { Attachment, Message } from './types';

const PAGE = 60;
const STALE_MS = 5 * 60_000;
const COLUMNS = 'id,role,content,status,error,attachments,metadata,seq,created_at';

type View = { key: string; conversationId: string | null };
const blank = (): View => ({ key: uid(), conversationId: null });

export function useChat(notify: (text: string) => void) {
  const [view, setViewState] = useState<View>(blank);
  const viewRef = useRef(view);
  const [messages, setMessages] = useState<Message[]>([]);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);
  const [hasOlder, setHasOlder] = useState(false);
  const [streams, setStreams] = useState<ReadonlySet<string>>(new Set());
  const aborts = useRef(new Map<string, AbortController>());
  // Text received so far, kept outside React so leaving and reopening a chat loses nothing.
  const partial = useRef(new Map<string, string>());
  const frame = useRef(0);
  const spoken = useRef<Promise<unknown>>(Promise.resolve());

  const setView = (v: View) => { viewRef.current = v; setViewState(v); };
  const syncStreams = () => setStreams(new Set(aborts.current.keys()));

  const tidy = useCallback((row: any): Message => {
    const m = normalise(row);
    if (m.status !== 'streaming') return m;
    const live = partial.current.get(m.id);
    if (live !== undefined) return { ...m, content: live };
    // The server died mid-answer; do not show a spinner forever.
    const at = Date.parse(m.created_at);
    if (!Number.isFinite(at) || Date.now() - at > STALE_MS) return { ...m, status: 'error', error: 'This answer was interrupted.' };
    return m;
  }, []);

  const load = useCallback(async (conversationId: string, key: string, before?: number) => {
    let query = supabase.from('messages').select(COLUMNS).eq('conversation_id', conversationId).in('role', ['user', 'assistant']);
    if (before) query = query.lt('seq', before);
    const { data, error } = await query.order('seq', { ascending: false }).limit(PAGE);
    if (viewRef.current.key !== key) return;
    setLoading(false);
    if (error) return notify('This chat could not be loaded. Check your connection.');
    const page = Array.isArray(data) ? data : [];
    const rows = [...page].reverse().map(tidy);
    setHasOlder(page.length === PAGE);
    setMessages((now) => (before ? [...rows, ...now] : rows));
  }, [notify, tidy]);

  const open = useCallback((conversationId: string | null) => {
    if (conversationId && viewRef.current.conversationId === conversationId) return;
    const next = conversationId ? { key: conversationId, conversationId } : blank();
    setView(next);
    setMessages([]);
    setStatus('');
    setHasOlder(false);
    setLoading(Boolean(conversationId));
    if (conversationId) void load(conversationId, next.key);
  }, [load]);

  // Follow changes made on other devices.
  useEffect(() => {
    const id = view.conversationId;
    if (!id) return;
    const channel = supabase.channel(`chat-${id}-${uid()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: `conversation_id=eq.${id}` }, (change) => {
        if (aborts.current.has(id)) return; // our own stream is already updating the screen
        if (change.eventType === 'DELETE') {
          const gone = (change.old as { id?: string } | null)?.id;
          if (gone) setMessages((now) => now.filter((m) => m.id !== gone));
          return;
        }
        if (!(change.new as { id?: string } | null)?.id) return;
        const row = tidy(change.new);
        if (row.role !== 'user' && row.role !== 'assistant') return;
        setMessages((now) => [...now.filter((m) => m.id !== row.id), row].sort((a, b) => a.seq - b.seq));
      }).subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [tidy, view.conversationId]);

  const run = useCallback(async (request: ChatRequest, placeholders: Message[]): Promise<boolean> => {
    let key = viewRef.current.key;
    if (aborts.current.has(key) || !placeholders.length) return false;
    const control = new AbortController();
    aborts.current.set(key, control);
    syncStreams();
    const temporary = placeholders[placeholders.length - 1].id;
    let answer = '';
    const shown = () => viewRef.current.key === key;
    const show = (change: (now: Message[]) => Message[]) => { if (shown()) setMessages(change); };
    const flush = () => {
      frame.current = 0;
      setMessages((now) => now.map((m) => (partial.current.has(m.id) && m.status === 'streaming' ? { ...m, content: partial.current.get(m.id)! } : m)));
    };
    show((now) => [...now, ...placeholders]);
    setStatus('');
    try {
      await streamChat(request, (e) => {
        if (e.type === 'ready') {
          answer = e.assistantMessage.id;
          partial.current.set(answer, '');
          const user = normalise(e.userMessage);
          show((now) => [...now.filter((m) => m.id !== user.id && m.id !== temporary), user, normalise(e.assistantMessage)]);
          if (key !== e.conversationId) {
            aborts.current.delete(key);
            aborts.current.set(e.conversationId, control);
            if (shown()) setView({ key: e.conversationId, conversationId: e.conversationId });
            key = e.conversationId;
            syncStreams();
          }
        } else if (e.type === 'delta') {
          partial.current.set(answer, (partial.current.get(answer) ?? '') + e.text);
          if (shown()) setStatus('');
          frame.current ||= requestAnimationFrame(flush);
        } else if (e.type === 'status' || e.type === 'tool') {
          if (shown()) setStatus(e.type === 'status' ? e.text : e.summary);
        } else if (e.message) {
          const final = normalise(e.message);
          partial.current.delete(answer);
          show((now) => now.map((m) => (m.id === final.id ? final : m)));
        }
      }, control.signal);
    } catch (e) {
      if (!answer) {
        // Nothing was stored, so take the bubbles back and let the caller restore the draft.
        show((now) => now.filter((m) => !placeholders.some((p) => p.id === m.id)));
        if (!control.signal.aborted) notify(e instanceof Error ? e.message : 'Muxi is unavailable right now.');
        return false;
      }
      const text = partial.current.get(answer) ?? '';
      show((now) => now.map((m) => (m.id === answer
        ? control.signal.aborted
          ? { ...m, content: text, status: 'complete', metadata: { ...m.metadata, stopped: true } }
          : { ...m, content: text, status: 'error', error: e instanceof Error ? e.message : 'The answer was interrupted.' }
        : m)));
    } finally {
      partial.current.delete(answer);
      aborts.current.delete(key);
      syncStreams();
      if (shown()) setStatus('');
    }
    return true;
  }, [notify]);

  const send = useCallback((content: string, attachments: Attachment[], options: { think: boolean; search: boolean; agentId: string | null; model?: { provider: string; id: string } | null }) => {
    const base = { error: null, seq: Number.MAX_SAFE_INTEGER, created_at: new Date().toISOString(), metadata: { sources: [], tools: [] } };
    const messageId = uid();
    return run(
      { content, attachments, messageId, conversationId: viewRef.current.conversationId ?? undefined, ...options },
      [
        { ...base, id: messageId, role: 'user', content, attachments, status: 'complete' },
        { ...base, id: uid(), role: 'assistant', content: '', attachments: [], status: 'streaming' },
      ],
    );
  }, [run]);

  const retry = useCallback(async (options: { think: boolean; search: boolean; model?: { provider: string; id: string } | null }) => {
    const id = viewRef.current.conversationId;
    if (!id) return;
    setMessages((now) => { const kept = [...now]; while (kept.at(-1)?.role === 'assistant') kept.pop(); return kept; });
    const done = await run({ conversationId: id, regenerate: true, ...options }, [{
      id: uid(), role: 'assistant', content: '', attachments: [], status: 'streaming', error: null,
      seq: Number.MAX_SAFE_INTEGER, created_at: new Date().toISOString(), metadata: { sources: [], tools: [] },
    }]);
    if (!done && viewRef.current.conversationId === id) void load(id, viewRef.current.key);
  }, [load, run]);

  const stop = useCallback(() => aborts.current.get(viewRef.current.key)?.abort(), []);

  /** Queues a spoken exchange so turns are stored in the order they happened. */
  const addSpoken = useCallback((user: string, muxi: string, agentId: string | null) => {
    const started = viewRef.current;
    spoken.current = spoken.current.then(async () => {
      const saved = await saveSpoken(started.conversationId, agentId, user, muxi);
      // Later turns queued from the same view must join this conversation, not start another.
      started.conversationId = saved;
      if (viewRef.current === started) setView({ key: saved, conversationId: saved });
      if (viewRef.current.conversationId === saved) await load(saved, viewRef.current.key);
    }).catch(() => notify('Part of the voice chat could not be saved.'));
  }, [load, notify]);

  return {
    viewKey: view.key, conversationId: view.conversationId, messages, status, loading, hasOlder,
    busy: streams.has(view.key), open, send, retry, stop, addSpoken,
    loadOlder: () => { if (view.conversationId && messages[0]) void load(view.conversationId, view.key, messages[0].seq); },
  };
}
