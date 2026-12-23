import { beforeEach, describe, expect, it, vi } from 'vitest';
import { choose, handler, sseData } from '../../supabase/functions/muxi/index';

const USER = '11111111-1111-4111-8111-111111111111';
const CONVO = '22222222-2222-4222-8222-222222222222';
const FILE = '33333333-3333-4333-8333-333333333333';
type Row = Record<string, any>;
let messages: Row[]; let approvals: Row[]; let usage: Row[]; let llm: Row[]; let native: Row[]; let tokens: Row[];
let replies: Record<string, (body: Row, signal?: AbortSignal | null) => Response>; let limited: boolean; let liveModels: string[]; let seq: number;

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
const sse = (...events: unknown[]) => new Response(events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''));
const say = (text: string) => sse({ choices: [{ delta: { content: text } }] }, '[DONE]');

beforeEach(() => {
  Object.assign(process.env, { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', GROQ_API_KEY: 'k', GEMINI_API_KEY: 'k', EXA_API_KEY: 'k', OPENROUTER_API_KEY: '', NVIDIA_API_KEY: '' });
  approvals = []; usage = []; llm = []; native = []; tokens = []; limited = false; seq = 100; liveModels = ['gemini-4-live'];
  messages = [];
  replies = { groq: () => say('Hello'), gemini: () => say('From Gemini') };
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input); const body = init.body ? JSON.parse(String(init.body)) : {}; const method = init.method ?? 'GET';
    const table = url.pathname.replace('/rest/v1/', '');
    if (url.pathname === '/auth/v1/user') return new Headers(init.headers).get('authorization') === 'Bearer good' ? json({ id: USER }) : json({}, 401);
    if (table === 'rpc/consume_rate_limit') return json(!limited);
    if (table === 'preferences') return json([{ tools: { personality: 'focus' } }]);
    if (table === 'memories') return json([{ content: 'Lives in Lilongwe' }]);
    if (table === 'profiles') return json([{ display_name: 'Davie' }]);
    if (table === 'agents') return json([]);
    if (table === 'conversations') return json(method === 'POST' ? [{ id: CONVO, ...body }] : [{ id: CONVO, agent_id: null }]);
    if (table === 'approvals') { approvals.push(body); return json([body]); }
    if (table === 'model_usage') { usage.push(body); return json([body]); }
    if (table === 'stored_files') return json([{ object_path: `${USER}/a.pdf`, original_filename: 'a.pdf', content_type: 'application/pdf', file_size: 3 }]);
    if (table === 'messages') {
      const id = url.searchParams.get('id')?.slice(3);
      if (method === 'POST') { const row = { id: `m${seq}`, seq: seq++, attachments: [], ...body }; messages.push(row); return json([row]); }
      if (method === 'PATCH') { const row = messages.find((m) => m.id === id)!; Object.assign(row, body); return json([row]); }
      if (method === 'DELETE') { messages = messages.filter((m) => m.id !== id); return json([]); }
      expect(url.searchParams.get('order')).toBe('seq.desc');
      return json([...messages].sort((a, b) => b.seq - a.seq).slice(0, Number(url.searchParams.get('limit'))));
    }
    if (url.pathname.startsWith('/storage/v1/object/authenticated/')) return new Response(new Uint8Array([1, 2, 3]));
    if (url.host === 'api.exa.ai') return json({ results: [{ title: 'News', url: 'https://news.test/a', text: 'Kwacha steady' }] });
    if (url.pathname.endsWith('/auth_tokens')) { tokens.push(body); return json({ name: 'auth_tokens/abc' }); }
    if (url.pathname.endsWith(':streamGenerateContent')) { native.push(body); return sse({ candidates: [{ content: { parts: [{ text: 'It is a PDF' }] } }] }); }
    if (url.pathname === '/v1beta/models') return json({ models: liveModels.map((m) => ({ name: `models/${m}`, supportedGenerationMethods: ['bidiGenerateContent'] })) });
    if (url.pathname.endsWith('/models')) return json({ data: [] });
    if (url.pathname.endsWith('/chat/completions')) { llm.push(body); return replies[url.host.includes('groq') ? 'groq' : 'gemini'](body, init.signal); }
    throw new Error(`unexpected ${method} ${input}`);
  });
});

const call = (path: string, body?: unknown, method = 'POST', token = 'good') => handler(new Request(`https://x/functions/v1/muxi/${path}`, { method, headers: { authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined }));
async function events(res: Response) { const out: Row[] = []; for await (const d of sseData(res.body!)) out.push(JSON.parse(d)); return out; }

describe('chat', () => {
  it('rejects anonymous callers and enforces the rate limit', async () => {
    expect((await call('chat', { content: 'hi' }, 'POST', 'bad')).status).toBe(401);
    limited = true;
    expect((await call('chat', { content: 'hi' })).status).toBe(429);
    expect(messages).toHaveLength(0);
  });

  it('streams, persists both sides and logs usage', async () => {
    const out = await events(await call('chat', { content: 'hi' }));
    expect(out.map((e) => e.type)).toEqual(['ready', 'delta', 'done']);
    expect(messages.map((m) => [m.role, m.content, m.status])).toEqual([['user', 'hi', undefined], ['assistant', 'Hello', 'complete']]);
    expect(usage[0]).toMatchObject({ provider: 'groq', status: 'ok' });
    expect(llm[0].messages[0].content).toContain('Lives in Lilongwe');
  });

  it('sends the newest 40 messages in reading order, not the oldest', async () => {
    messages = Array.from({ length: 70 }, (_, i) => ({ id: `h${i}`, seq: i, role: i % 2 ? 'assistant' : 'user', content: `turn ${i}`, attachments: [] }));
    await events(await call('chat', { content: 'latest', conversationId: CONVO }));
    const sent = llm[0].messages.slice(1).map((m: Row) => m.content);
    expect(sent[0]).toBe('turn 30');
    expect(sent.at(-2)).toBe('turn 69');
    expect(sent.at(-1)).toBe('latest');
  });

  it('falls back to the next provider before any text is shown', async () => {
    replies.groq = () => json({ error: 'over capacity' }, 503);
    const out = await events(await call('chat', { content: 'hi' }));
    expect(out.at(-1)!.message).toMatchObject({ content: 'From Gemini', metadata: { provider: 'gemini' } });
  });

  it('reports a clean error when everything is down, and retry replaces it', async () => {
    replies.groq = replies.gemini = () => json({ error: 'secret detail' }, 500);
    const failed = await events(await call('chat', { content: 'hi' }));
    expect(failed.at(-1)).toMatchObject({ type: 'error' });
    expect(JSON.stringify(failed)).not.toContain('secret detail');
    replies.groq = () => say('Recovered');
    await events(await call('chat', { conversationId: CONVO, regenerate: true }));
    expect(messages.map((m) => m.content)).toEqual(['hi', 'Recovered']);
  });

  it('asks for approval instead of saving memory itself', async () => {
    replies.groq = (body) => body.messages.at(-1).role === 'tool' ? say('Please approve it') : sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'propose_memory', arguments: '{"content":"Likes ' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'tea"}' } }] } }] }, '[DONE]');
    const out = await events(await call('chat', { content: 'remember I like tea' }));
    expect(approvals[0]).toMatchObject({ tool_id: 'save_memory', input: { content: 'Likes tea' } });
    expect(out.find((e) => e.type === 'tool')).toMatchObject({ status: 'awaiting_approval' });
    expect(out.at(-1)!.message.content).toBe('Please approve it');
  });

  it('searches when asked and returns the sources', async () => {
    const out = await events(await call('chat', { content: 'What is the kwacha rate right now?', search: true }));
    expect(out.at(-1)!.message.metadata.sources).toEqual([{ title: 'News', url: 'https://news.test/a' }]);
    expect(llm[0].messages[0].content).toContain('Kwacha steady');
  });

  it('routes PDFs to Gemini with the file inline', async () => {
    const out = await events(await call('chat', { content: 'What is this?', attachments: [{ id: FILE, name: 'a.pdf', type: 'application/pdf' }] }));
    expect(native[0].contents[0].parts[0].inlineData).toEqual({ mimeType: 'application/pdf', data: 'AQID' });
    expect(out.at(-1)!.message.content).toBe('It is a PDF');
  });

  it('saves the partial answer when the user stops', async () => {
    replies.groq = (_body, signal) => new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Part"}}]}\n\n'));
        signal?.addEventListener('abort', () => c.error(signal.reason));
      },
    }));
    const reader = (await call('chat', { content: 'hi' })).body!.getReader();
    const dec = new TextDecoder();
    let seen = '';
    while (!seen.includes('Part')) seen += dec.decode((await reader.read()).value);
    await reader.cancel();
    await vi.waitFor(() => expect(messages.at(-1)).toMatchObject({ content: 'Part', status: 'complete', metadata: { stopped: true } }));
  });
});

describe('live', () => {
  it('mints a locked single-use token and never returns the key', async () => {
    const res = await call('live', { language: 'ny' });
    const body = await res.json();
    expect(body).toEqual({ token: 'auth_tokens/abc', model: 'gemini-4-live' });
    expect(tokens[0].uses).toBe(1);
    expect(tokens[0].bidiGenerateContentSetup.model).toBe('models/gemini-4-live');
    expect(tokens[0].bidiGenerateContentSetup.systemInstruction.parts[0].text).toContain('Chichewa');
  });
  it('prefers models the key can reach', () => {
    expect(choose(['a', 'b'], ['b'])).toEqual(['b']);
    expect(choose(['a', 'b'], [])).toEqual(['a', 'b']);
  });
});

it('will not delete an account without confirmation', async () => {
  expect((await call('account', {}, 'DELETE')).status).toBe(400);
});
