import { beforeEach, describe, expect, it, vi } from 'vitest';
import { choose, handler, moodFromEvent, shouldThink, sseData, taskKind } from '../../supabase/functions/muxi/index';

const USER = '11111111-1111-4111-8111-111111111111';
const CONVO = '22222222-2222-4222-8222-222222222222';
const FILE = '33333333-3333-4333-8333-333333333333';
type Row = Record<string, any>;
let messages: Row[]; let approvals: Row[]; let usage: Row[]; let llm: Row[]; let native: Row[]; let tokens: Row[];
let replies: Record<string, (body: Row, signal?: AbortSignal | null) => Response>; let limited: boolean; let liveModels: string[]; let seq: number; let storageFiles: string[]; let auditEvents: Row[];

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
const sse = (...events: unknown[]) => new Response(events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''));
const say = (text: string) => sse({ choices: [{ delta: { content: text } }] }, '[DONE]');

beforeEach(() => {
  Object.assign(process.env, { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', GROQ_API_KEY: 'k', GEMINI_API_KEY: 'k', EXA_API_KEY: 'k', OPENROUTER_API_KEY: '', NVIDIA_API_KEY: '' });
  approvals = []; usage = []; llm = []; native = []; tokens = []; limited = false; seq = 100; liveModels = ['gemini-4-live']; storageFiles = []; auditEvents = [];
  messages = [];
  replies = { groq: () => say('Hello'), gemini: () => say('From Gemini') };
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input); const method = init.method ?? 'GET';
    let body: Row = {};
    if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { /* binary upload */ } }
    const table = url.pathname.replace('/rest/v1/', '');
    const paged = (rows: Row[]) => {
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      return json(rows.slice(offset, offset + limit));
    };
    if (url.pathname === '/auth/v1/user') return new Headers(init.headers).get('authorization') === 'Bearer good' ? json({ id: USER, email: 'test@example.com' }) : json({}, 401);
    if (url.pathname === '/auth/v1/token') return body.password === 'pw' ? json({ user: { id: USER, email: 'test@example.com' } }) : json({ error: 'invalid' }, 401);
    if (url.pathname.startsWith('/auth/v1/admin/users/') && method === 'DELETE') return json({});
    if (table === 'rpc/consume_rate_limit') return json(!limited);
    if (table === 'preferences') return paged([{ tools: { personality: 'focus' } }]);
    if (table === 'memories') return paged([{ content: 'Lives in Lilongwe' }]);
    if (table === 'profiles') return paged([{ display_name: 'Davie' }]);
    if (table === 'agents') return paged([]);
    if (table === 'tasks') {
      if (method === 'POST') return json([{ id: FILE, title: body.title, status: 'queued' }]);
      if (method === 'PATCH') return json([{ id: FILE, title: body.title ?? 'Buy milk', status: body.status ?? 'queued' }]);
      if (method === 'DELETE') return json([{ id: FILE, title: 'Buy milk' }]);
      return paged([{ id: FILE, title: 'Buy milk', status: 'queued' }]);
    }
    if (table === 'conversations') return method === 'POST' ? json([{ id: CONVO, ...body }]) : paged([{ id: CONVO, agent_id: null }]);
    if (table === 'approvals') { if (method === 'POST') approvals.push(body); return paged(approvals); }
    if (table === 'model_usage') { if (method === 'POST') usage.push(body); return paged(usage); }
    if (table === 'audit_logs') { if (method === 'POST') auditEvents.push(body); return json([]); }
    if (table === 'google_connections' || table === 'scheduled_jobs' || table === 'job_runs' || table === 'notifications') return json([]);
    if (table === 'stored_files') {
      if (method === 'POST') return json([{ id: FILE, ...body }]);
      return paged([{ object_path: `${USER}/a.pdf`, original_filename: 'a.pdf', content_type: 'application/pdf', file_size: 3 }]);
    }
    if (table === 'messages') {
      const id = url.searchParams.get('id')?.slice(3);
      if (method === 'POST') { const row = { id: `m${seq}`, seq: seq++, attachments: [], ...body }; messages.push(row); return json([row]); }
      if (method === 'PATCH') { const row = messages.find((m) => m.id === id)!; Object.assign(row, body); return json([row]); }
      if (method === 'DELETE') { messages = messages.filter((m) => m.id !== id); return json([]); }
      const order = url.searchParams.get('order') ?? 'seq.desc';
      expect(order).toMatch(/^seq\.(asc|desc)$/);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 40);
      const sorted = [...messages].sort((a, b) => order === 'seq.asc' ? a.seq - b.seq : b.seq - a.seq);
      return json(sorted.slice(offset, offset + limit));
    }
    if (url.pathname.startsWith('/storage/v1/object/authenticated/')) return new Response(new Uint8Array([1, 2, 3]));
    if (url.pathname.startsWith('/storage/v1/object/sign/')) return json({ signedURL: '/object/sign/x?token=t' });
    if (url.pathname.startsWith('/storage/v1/object/list/')) return json(storageFiles.map((name) => ({ name })));
    if (url.pathname.startsWith('/storage/v1/object/omux-user-files/') && method === 'POST') return json({});
    if (url.pathname === '/storage/v1/object/omux-user-files' && method === 'DELETE') { storageFiles = []; return json([]); }
    if (url.host === 'api.exa.ai') return json({ results: [{ title: 'News', url: 'https://news.test/a', text: 'Kwacha steady' }] });
    if (url.host === 'www.googleapis.com' && url.pathname.startsWith('/youtube/v3/search')) {
      return json({ items: [{ id: { videoId: 'abc123xyz01' }, snippet: { title: 'Kwacha explainer', channelTitle: 'News MW' } }] });
    }
    if (url.pathname.endsWith('/auth_tokens')) { tokens.push(body); return json({ name: 'auth_tokens/abc' }); }
    if (url.pathname.endsWith(':generateContent')) {
      return json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: Buffer.from('PNG').toString('base64') } }] } }] });
    }
    if (url.pathname.endsWith(':streamGenerateContent')) { native.push(body); return sse({ candidates: [{ content: { parts: [{ text: 'It is a PDF' }] } }] }); }
    if (url.pathname === '/v1beta/models') return json({ models: liveModels.map((m) => ({ name: `models/${m}`, supportedGenerationMethods: ['bidiGenerateContent'] })) });
    if (url.pathname.endsWith('/models')) {
      if (url.host.includes('groq')) return json({ data: [{ id: 'openai/gpt-oss-20b' }, { id: 'openai/gpt-oss-120b' }, { id: 'whisper-large-v3' }, { id: 'broken-model' }] });
      if (url.host.includes('googleapis')) return json({ data: [{ id: 'gemini-flash-latest' }, { id: 'gemini-3.8-flash' }] });
      return json({ data: [] });
    }
    if (url.pathname.endsWith('/chat/completions')) {
      if (body.stream === false) {
        if (String(body.model).includes('broken')) return json({ error: 'not found' }, 404);
        return json({ choices: [{ message: { content: 'ok' } }] });
      }
      llm.push(body); return replies[url.host.includes('groq') ? 'groq' : 'gemini'](body, init.signal);
    }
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

  it('starts a chat when the agent lookup returns nothing usable', async () => {
    const real = globalThis.fetch as typeof fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname.replace('/rest/v1/', '') === 'agents') return new Response('', { status: 200 });
      return real(input, init);
    });
    const res = await call('chat', { content: 'hi', agentId: '44444444-4444-4444-8444-444444444444' });
    expect(res.status).toBe(200);
    expect((await events(res))[0].type).toBe('ready');
  });

  it('returns a clean error when a chat cannot be created', async () => {
    const real = globalThis.fetch as typeof fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname.replace('/rest/v1/', '') === 'conversations' && (init?.method ?? 'GET') === 'POST') {
        return new Response('[]', { status: 201, headers: { 'Content-Type': 'application/json' } });
      }
      return real(input, init);
    });
    const res = await call('chat', { content: 'hi' });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Could not start this chat. Please try again.' });
  });

  it('streams, persists both sides and logs usage', async () => {
    const out = await events(await call('chat', { content: 'hi' }));
    expect(out.map((e) => e.type)).toEqual(['ready', 'delta', 'done']);
    expect(messages.map((m) => [m.role, m.content, m.status])).toEqual([['user', 'hi', undefined], ['assistant', 'Hello', 'complete']]);
    expect(usage[0]).toMatchObject({ provider: 'groq', status: 'ok' });
    expect(llm[0].messages[0].content).toContain('Lives in Lilongwe');
    expect(llm[0].messages[0].content).toContain('Mood: even and composed');
    expect(llm[0].messages[0].content).toContain('Meet them as an equal');
    expect(llm[0].messages[0].content).toContain('generate_image');
    expect(llm[0].messages[0].content).toContain('set_style');
    expect(llm[0].messages[0].content).toContain('Settings');
    expect(llm[0].messages[0].content).not.toContain('There is no Settings screen');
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

  it('does not write provider credentials to warning or error logs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      replies.groq = replies.gemini = () => json({ error: 'secret detail api_key=hunter2 Bearer abcdefghijklmnopqrstuvwxyz' }, 500);
      const failed = await events(await call('chat', { content: 'hi' }));
      const logged = [...warn.mock.calls, ...error.mock.calls].flat().join(' ');
      expect(JSON.stringify(failed)).not.toContain('secret detail');
      expect(logged).not.toContain('secret detail');
      expect(logged).not.toContain('hunter2');
      expect(logged).not.toContain('abcdefghijklmnopqrstuvwxyz');
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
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

  it('draws a picture into private storage and attaches it to the message', async () => {
    replies.groq = (body) => body.messages.at(-1).role === 'tool' ? say('Here is the picture.') : sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'img1', function: { name: 'generate_image', arguments: '{"prompt":"A baobab at dusk"}' } }] } }] },
      '[DONE]');
    const out = await events(await call('chat', { content: 'draw a baobab' }));
    expect(out.find((e) => e.type === 'tool')).toMatchObject({ name: 'generate_image', status: 'done' });
    expect(out.at(-1)!.message.metadata.images).toEqual([{ id: FILE, alt: 'draw a baobab', url: 'https://db.test/storage/v1/object/sign/x?token=t' }]);
    expect(out.at(-1)!.message.content).toBe('Here is the picture.');
  });

  it('updates a task while the turn continues', async () => {
    replies.groq = (body) => body.messages.at(-1).role === 'tool' ? say('Milk is done.') : sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 't1', function: { name: 'update_task', arguments: `{"id":"${FILE}","status":"completed"}` } }] } }] },
      '[DONE]');
    const out = await events(await call('chat', { content: 'Mark buy milk complete' }));
    expect(out.find((e) => e.type === 'tool')).toMatchObject({ name: 'update_task', status: 'done' });
    expect(out.at(-1)!.message.content).toBe('Milk is done.');
  });

  it('lists the live tool catalog when asked', async () => {
    replies.groq = (body) => body.messages.at(-1).role === 'tool' ? say('I can search and remember.') : sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'lt1', function: { name: 'list_tools', arguments: '{}' } }] } }] },
      '[DONE]');
    const out = await events(await call('chat', { content: 'what tools can you run?' }));
    expect(out.find((e) => e.type === 'tool')).toMatchObject({ name: 'list_tools', status: 'done' });
    const listed = JSON.parse(llm[1].messages.find((m: Row) => m.role === 'tool').content);
    expect(listed.available.some((t: Row) => t.name === 'web_search')).toBe(true);
    expect(listed.unavailable.some((t: Row) => t.id === 'os_shell')).toBe(true);
  });

  it('changes theme and mood immediately', async () => {
    replies.groq = (body) => body.messages.at(-1).role === 'tool' ? say('Switched to light and calm.') : sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'st1', function: { name: 'set_style', arguments: '{"theme":"light","mood":"calm"}' } }] } }] },
      '[DONE]');
    const out = await events(await call('chat', { content: 'use the light theme and a calm mood' }));
    expect(out.find((e) => e.type === 'tool')).toMatchObject({ name: 'set_style', status: 'done' });
    expect(out.at(-1)!.message.content).toBe('Switched to light and calm.');
  });

  it('searches when asked and returns the sources', async () => {
    const out = await events(await call('chat', { content: 'What is the kwacha rate right now?', search: true }));
    expect(out.at(-1)!.message.metadata.sources).toEqual([{ title: 'News', url: 'https://news.test/a' }]);
    expect(llm[0].messages[0].content).toContain('Kwacha steady');
  });

  it('searches with the file name when the message has no text', async () => {
    const out = await events(await call('chat', { content: '', attachments: [{ id: FILE, name: 'kwacha.pdf', type: 'application/pdf' }], search: true }));
    expect(out.find((e) => e.type === 'tool')).toMatchObject({ name: 'web_search', status: 'done' });
    expect(out.at(-1)!.type).toBe('done');
  });

  it('pulls YouTube videos into chat metadata', async () => {
    process.env.YOUTUBE_API_KEY = 'k';
    replies.groq = (body) => body.messages.at(-1).role === 'tool' ? say('Here is a video') : sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'youtube_search', arguments: '{"query":"kwacha"' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '}' } }] } }] }, '[DONE]');
    const out = await events(await call('chat', { content: 'show a video about the kwacha' }));
    expect(out.at(-1)!.message.metadata.videos).toEqual([{
      id: 'abc123xyz01', title: 'Kwacha explainer', channel: 'News MW',
      thumb: 'https://i.ytimg.com/vi/abc123xyz01/hqdefault.jpg', url: 'https://www.youtube.com/watch?v=abc123xyz01',
    }]);
  });

  it('uses the model the user picked before falling back', async () => {
    replies.gemini = () => say('From the chosen model');
    const out = await events(await call('chat', { content: 'hi', model: { provider: 'gemini', id: 'gemini-flash-latest' } }));
    expect(out.at(-1)!.message).toMatchObject({ content: 'From the chosen model', metadata: { provider: 'gemini' } });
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
    expect(tokens[0].bidiGenerateContentSetup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Aoede');
  });

  it('uses the live voice the client asked for mid-conversation', async () => {
    await call('live', { language: 'en', voice: 'Puck' });
    expect(tokens[0].bidiGenerateContentSetup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Puck');
  });
  it('prefers models the key can reach', () => {
    expect(choose(['a', 'b'], ['b'])).toEqual(['b']);
    expect(choose(['a', 'b'], [])).toEqual(['a', 'b']);
  });
});

describe('thinking', () => {
  it('turns DeepThink on for hard work even when the user did not tap it', () => {
    expect(shouldThink('hi', false)).toBe(false);
    expect(shouldThink('hi', true)).toBe(true);
    expect(shouldThink('Compare these two architectures and recommend one', false)).toBe(true);
    expect(shouldThink('x'.repeat(240), false)).toBe(true);
  });

  it('routes code, writing and thinking to dedicated model lanes', () => {
    expect(taskKind('hi', false)).toBe('chat');
    expect(taskKind('fix this typescript bug', false)).toBe('code');
    expect(taskKind('write a short poem', false)).toBe('write');
    expect(taskKind('hi', true)).toBe('think');
  });
});

describe('mood from events', () => {
  it('lingers unless the turn is a real event, and leaves explicit asks alone', () => {
    expect(moodFromEvent('hi', 'steady')).toBeNull();
    expect(moodFromEvent('thanks', 'warm')).toBeNull();
    expect(moodFromEvent('switch to calm mood', 'bright')).toBeNull();
    expect(moodFromEvent('love mode', 'steady')).toBeNull();
  });

  it('moves the way a person would from what just happened', () => {
    expect(moodFromEvent('I missed you', 'steady')).toBe('love');
    expect(moodFromEvent('ndikukonda', 'steady')).toBe('love');
    expect(moodFromEvent('you messed up', 'steady')).toBe('shame');
    expect(moodFromEvent("I'll ask ChatGPT instead", 'steady')).toBe('jealous');
    expect(moodFromEvent("I'm so sad and lonely", 'steady')).toBe('warm');
    expect(moodFromEvent("I'm overwhelmed and I can't do this", 'steady')).toBe('calm');
    expect(moodFromEvent("haha we did it", 'steady')).toBe('bright');
    expect(moodFromEvent('debug this TypeError', 'steady')).toBe('focused');
    expect(moodFromEvent("no, you're wrong", 'steady')).toBe('stubborn');
    expect(moodFromEvent('you are useless', 'steady')).toBe('rude');
    expect(moodFromEvent('I love you', 'love')).toBeNull();
  });

  it('applies the new mood to the next reply without waiting to be asked', async () => {
    const out = await events(await call('chat', { content: 'I missed you' }));
    expect(out.at(-1)!.type).toBe('done');
    expect(llm[0].messages[0].content).toContain('Mood: fond and close');
    expect(llm[0].messages[0].content).toContain('Your mood just moved to love');
  });
});

it('will not delete an account without confirmation', async () => {
  expect((await call('account', {}, 'DELETE')).status).toBe(400);
});

it('disconnects Google for the signed-in user', async () => {
  const res = await call('google', undefined, 'DELETE');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ connected: false, connection: null });
});

it('lists working models grouped by provider', async () => {
  const res = await call('models', undefined, 'GET');
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.providers.map((p: { id: string }) => p.id)).toEqual(['groq', 'gemini', 'opencode', 'openrouter', 'nvidia']);
  expect(body.providers.find((p: { id: string }) => p.id === 'groq').configured).toBe(true);
  expect(body.providers.find((p: { id: string }) => p.id === 'opencode').configured).toBe(false);
  const groq = body.providers.find((p: { id: string }) => p.id === 'groq');
  const ids = groq.models.map((m: { id: string }) => m.id);
  expect(ids).toContain('openai/gpt-oss-20b');
  expect(ids).not.toContain('whisper-large-v3');
  expect(ids).not.toContain('broken-model');
  expect(groq.models.every((m: { verified: boolean }) => m.verified)).toBe(true);
});


describe('security controls', () => {
  it('allows only configured origins and never returns a wildcard', async () => {
    process.env.APP_ORIGIN = 'https://app.omuxvi.com';
    const allowed = await handler(new Request('https://x/functions/v1/muxi/health', { headers: { origin: 'https://app.omuxvi.com' } }));
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('https://app.omuxvi.com');
    expect(allowed.headers.get('Vary')).toBe('Origin');
    const evil = await handler(new Request('https://x/functions/v1/muxi/health', { headers: { origin: 'https://evil.example' } }));
    expect(evil.status).toBe(403);
    expect(evil.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const preflight = await handler(new Request('https://x/functions/v1/muxi/chat', { method: 'OPTIONS', headers: { origin: 'https://app.omuxvi.com' } }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('https://app.omuxvi.com');
    const blocked = await handler(new Request('https://x/functions/v1/muxi/chat', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
    expect(blocked.status).toBe(403);
    const native = await handler(new Request('https://x/functions/v1/muxi/health', { headers: { origin: 'https://localhost' } }));
    expect(native.headers.get('Access-Control-Allow-Origin')).toBe('https://localhost');
    const pages = await handler(new Request('https://x/functions/v1/muxi/health', { headers: { origin: 'https://omuxvi84-max.github.io' } }));
    expect(pages.status).toBe(200);
    expect(pages.headers.get('Access-Control-Allow-Origin')).toBe('https://omuxvi84-max.github.io');
  });

  it('exports the signed-in user data with short-lived file links', async () => {
    const res = await handler(new Request('https://x/functions/v1/muxi/export', { headers: { authorization: 'Bearer good' } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toContain('muxi-export-');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await res.json();
    expect(body.format).toBe('muxi-export-v1');
    expect(body.account.email).toBe('test@example.com');
    expect(Object.keys(body.data)).toContain('messages');
    expect(body.data.stored_files[0].download_url).toContain('/storage/v1/object/sign/');
    expect(JSON.stringify(body)).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(auditEvents).toContainEqual(expect.objectContaining({
      actor_user_id: USER, action: 'data.exported', resource_type: 'export', resource_id: null,
    }));
    limited = true;
    expect((await call('export', undefined, 'GET')).status).toBe(429);
  });

  it('requires the account password before permanent deletion', async () => {
    expect((await call('account', { confirm: 'DELETE' }, 'DELETE')).status).toBe(400);
    expect((await call('account', { confirm: 'DELETE', password: 'wrong' }, 'DELETE')).status).toBe(403);
    storageFiles = ['a.txt', 'b.txt'];
    const res = await call('account', { confirm: 'DELETE', password: 'pw' }, 'DELETE');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    expect(storageFiles).toEqual([]);
    expect(auditEvents).toContainEqual(expect.objectContaining({ action: 'account.deleted', actor_user_id: null, resource_type: 'account' }));
  });

  it('does not delete the account if files cannot be listed', async () => {
    const real = globalThis.fetch as typeof fetch;
    let deleted = false;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname.startsWith('/storage/v1/object/list/')) return json({ error: 'busy' });
      if (url.pathname.startsWith('/auth/v1/admin/users/') && (init?.method ?? 'GET') === 'DELETE') {
        deleted = true;
        return json({});
      }
      return real(input, init);
    });
    const res = await call('account', { confirm: 'DELETE', password: 'pw' }, 'DELETE');
    expect(res.status).toBe(502);
    expect(deleted).toBe(false);
  });

  it('redacts secrets, emails and ids from log details', async () => {
    const { redact } = await import('../../supabase/functions/muxi/index');
    const line = redact(`failed for user@example.com token Bearer abcdefghijklmnopqrstuvwxyz.abcdefghij.abcdefghij key sk-1234567890abcdef oc_sk_testdata1234567890 id ${USER}`);
    expect(line).not.toContain('user@example.com');
    expect(line).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(line).not.toContain('sk-1234567890abcdef');
    expect(line).not.toContain('oc_sk_testdata1234567890');
    expect(line).not.toContain(USER);
    expect(line).toContain('[email]');
    expect(line).toContain('[jwt]');
    expect(line).toContain('[key]');
    expect(line).toContain('[id]');
  });
});
