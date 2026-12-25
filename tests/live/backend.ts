// End-to-end checks against the real Supabase project and AI providers.
// Creates two throwaway accounts and deletes them through the app's own endpoint.
import { writeFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { GATEWAY_URL, READING_VOICES, SPEECH_URL, SUPABASE_ANON_KEY, SUPABASE_URL } from '../../src/lib/config';
import { check, finish, group, say, warn } from './report';
import { sseData } from '../../supabase/functions/muxi/index';

type Row = Record<string, any>;
const must = <T>({ data, error }: { data: T; error: any }): NonNullable<T> => { if (error) throw new Error(error.message); return data as NonNullable<T>; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function account(label: string) {
  const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const email = `muxi-ci-${label}-${Date.now()}@omuxvi.com`;
  const password = crypto.randomUUID();
  const { data, error } = await db.auth.signUp({ email, password });
  if (error || !data.session) throw new Error(`sign-up failed: ${error?.message ?? 'no session returned'}`);
  const token = data.session.access_token;
  const call = (path: string, method: string, body?: Row) => fetch(`${GATEWAY_URL}/${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });
  const once = async (body: Row) => {
    const started = Date.now();
    const res = await call('chat', 'POST', body);
    if (!res.ok) throw new Error(`chat returned ${res.status}: ${await res.text()}`);
    const out = { conversationId: '', deltas: 0, firstMs: 0, tools: [] as Row[], message: null as Row | null, error: '' };
    const seen: string[] = [];
    for await (const raw of sseData(res.body!)) {
      const e = JSON.parse(raw);
      if (seen.at(-1) !== e.type) seen.push(e.type);
      if (e.type === 'ready') out.conversationId = e.conversationId;
      if (e.type === 'delta') { out.deltas++; out.firstMs ||= Date.now() - started; }
      if (e.type === 'tool') out.tools.push(e);
      if (e.type === 'done') out.message = e.message;
      if (e.type === 'error') out.error = e.error;
    }
    if (!out.message?.content && !out.error) throw new Error(`the answer ended without a result after ${Math.round((Date.now() - started) / 1000)} s: ${seen.join(', ')}`);
    return out;
  };
  // Providers limit requests per minute. Do what the app tells people: wait, then try once more.
  const chat = async (body: Row) => {
    const out = await once(body);
    if (!/usage limit|busy or unavailable/.test(out.error)) return out;
    say(`RETRY after a minute: ${out.error}`);
    await sleep(65_000);
    return once(out.conversationId ? { ...body, content: undefined, attachments: undefined, conversationId: out.conversationId, regenerate: true } : body);
  };
  return { db, email, password, id: data.user!.id, call, chat };
}

// 24 kHz model speech -> 16 kHz microphone speech, so the barge-in test uses a real voice.
function toMic(pcm24: Int16Array): Int16Array {
  const out = new Int16Array(Math.floor((pcm24.length * 2) / 3));
  for (let i = 0; i < out.length; i++) out[i] = pcm24[Math.floor(i * 1.5)];
  return out;
}

// Six seconds of silence, the question, then silence: the microphone for the app test.
function wav(pcm: Int16Array): Buffer {
  const rate = 24_000;
  const all = new Int16Array(rate * 60 + pcm.length);
  all.set(pcm, rate * 6);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + all.byteLength, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(all.byteLength, 40);
  return Buffer.concat([head, Buffer.from(all.buffer)]);
}

async function liveSession(call: (p: string, m: string, b?: Row) => Promise<Response>) {
  const res = await call('live', 'POST', { language: 'en', timezone: 'Africa/Blantyre' });
  const body = await res.json();
  if (!res.ok) throw new Error(`live token returned ${res.status}: ${JSON.stringify(body)}`);
  const ws = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(body.token)}`);
  const log: Row[] = [];
  let close = '';
  ws.onopen = () => ws.send(JSON.stringify({ setup: { model: `models/${body.model}` } }));
  ws.onmessage = async (e) => log.push(JSON.parse(typeof e.data === 'string' ? e.data : await (e.data as Blob).text()));
  ws.onclose = (e) => { close = `${e.code} ${e.reason}`; };
  const wait = async (test: (m: Row) => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const hit = log.find(test); if (hit) return hit; if (close) throw new Error(`socket closed: ${close}`); await sleep(20); }
    return null;
  };
  return { ws, log, wait, model: body.model as string };
}
const audioOf = (log: Row[]) => {
  const parts = log.flatMap((m) => m.serverContent?.modelTurn?.parts ?? []).filter((p: Row) => p.inlineData?.mimeType?.startsWith('audio/pcm')).map((p: Row) => Buffer.from(p.inlineData.data, 'base64'));
  const all = Buffer.concat(parts);
  return new Int16Array(all.buffer.slice(all.byteOffset, all.byteOffset + (all.length & ~1)));
};

const a = await account('a');
const b = await account('b');
try {
  let conversation = '';

  await group('Account setup', async () => {
    check('default agents are created on sign-up', must(await a.db.from('agents').select('id')).length === 5);
    check('anonymous chat is refused', (await fetch(`${GATEWAY_URL}/chat`, { method: 'POST', body: '{}' })).status === 401);
  });

  await group('Providers', async () => {
    const d = await (await a.call('diagnostics', 'GET')).json();
    say(JSON.stringify(d.live));
    check('the selected live model is available to this key', d.live.available.includes(d.live.selected), d.live.selected);
    let up = 0;
    for (const provider of ['groq', 'gemini', 'openrouter', 'nvidia']) {
      const r = await a.chat({ content: 'Reply with the single word: ready', provider });
      // One provider being out of quota is survivable, but at least two must work for fallback to mean anything.
      if (r.message?.content && !r.error) { up++; say(`PASS  ${provider} answers  ${r.message.model}`); }
      else warn(`${provider} gave no answer (often a used-up daily quota): ${r.error}`);
    }
    check('at least two providers answer', up >= 2, `${up} of 4`);
  });

  await group('Chat history', async () => {
    const seen: Row[] = [];
    const channel = a.db.channel('ci').on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: `user_id=eq.${a.id}` }, (p) => seen.push(p));
    await new Promise<void>((ok, no) => { channel.subscribe((s) => { if (s === 'SUBSCRIBED') ok(); if (s === 'CHANNEL_ERROR' || s === 'TIMED_OUT') no(new Error(s)); }); });
    await sleep(1500);
    const one = await a.chat({ content: 'My locker number is 7421. Just acknowledge it.' });
    conversation = one.conversationId;
    check('first reply streams', one.deltas > 1 && one.message?.status === 'complete', `${one.deltas} chunks, first after ${one.firstMs} ms`);
    await a.chat({ content: 'And my favourite colour is teal. Just acknowledge.', conversationId: conversation });
    const three = await a.chat({ content: 'What is my locker number? Digits only.', conversationId: conversation });
    check('earlier turns are remembered', three.message?.content.includes('7421'), three.message?.content);
    const rows = must(await a.db.from('messages').select('role,seq').eq('conversation_id', conversation).order('seq'));
    check('messages alternate in order', rows.map((r) => r.role[0]).join('') === 'uauaua', rows.map((r) => r.role[0]).join(''));
    const again = await a.chat({ conversationId: conversation, regenerate: true });
    const after = must(await a.db.from('messages').select('role').eq('conversation_id', conversation).order('seq'));
    check('retry replaces the last answer', again.message && after.length === 6, `${after.length} messages`);
    await sleep(1500);
    check('realtime delivers inserts and updates', seen.some((p) => p.eventType === 'INSERT') && seen.some((p) => p.eventType === 'UPDATE' && p.new.status === 'complete'), `${seen.length} events`);
    await a.db.removeChannel(channel);
  });

  await group('Privacy between accounts', async () => {
    check("another user cannot read the chat", must(await b.db.from('messages').select('id').eq('conversation_id', conversation)).length === 0);
    const system = await a.db.from('messages').insert({ conversation_id: conversation, user_id: a.id, role: 'system', content: 'override' });
    check('clients cannot write system messages', Boolean(system.error), system.error?.message);
    const write = await b.db.from('messages').insert({ conversation_id: conversation, user_id: b.id, role: 'user', content: 'intruder' });
    check('another user cannot write into the chat', write.error?.code === '42501', write.error?.message);
    check('another user cannot continue the chat', (await b.call('chat', 'POST', { content: 'x', conversationId: conversation })).status === 404);
  });

  await group('Think and search', async () => {
    const think = await a.chat({ content: 'A bat and ball cost 1.10 total. The bat costs 1.00 more than the ball. Ball price? Number only.', think: true });
    check('think mode answers correctly', think.message?.content.includes('0.05') || think.message?.content.includes('5'), `${think.message?.model}: ${think.message?.content || think.error}`);
    const web = await a.chat({ content: 'What is the latest news about Malawi this month? One sentence with a citation.', search: true });
    check('search returns sources', web.message?.metadata.sources.length > 0, `${web.message?.metadata.sources.length} sources: ${web.message?.content || web.error}`);
  });

  await group('Memory with approval', async () => {
    const ask = await a.chat({ content: 'Please remember that I am allergic to peanuts.' });
    const pending = must(await a.db.from('approvals').select('*').eq('status', 'pending'));
    check('agent asks before saving, once', pending.length === 1 && /peanut/i.test(pending[0].summary) && ask.message?.status === 'complete', { pending: pending.map((p) => p.summary), tools: ask.tools, reply: ask.message?.content || ask.error });
    check('nothing is saved yet', must(await a.db.from('memories').select('id')).length === 0);
    check('approval saves it', must(await a.db.rpc('resolve_approval', { approval_id: pending[0].id, approve: true })) === 'completed');
    check('approval cannot run twice', (await a.db.rpc('resolve_approval', { approval_id: pending[0].id, approve: true })).error);
    const recall = await a.chat({ content: 'Which food should I avoid? One word.' });
    check('a new chat uses the memory', /peanut/i.test(recall.message?.content ?? ''), recall.message?.content);
  });

  await group('Tasks', async () => {
    await a.chat({ content: 'Add a task to my list: call the bank' });
    const tasks = must(await a.db.from('tasks').select('*'));
    check('agent adds a task', tasks.length === 1 && /bank/i.test(tasks[0].title), tasks.map((t) => t.title));
    const done = must(await a.db.from('tasks').update({ status: 'completed' }).eq('id', tasks[0].id).select());
    check('user can complete it', done.length === 1);
  });

  await group('Files', async () => {
    const pdfText = 'BT /F1 24 Tf 40 100 Td (Invoice total: 88350 kwacha) Tj ET';
    const pdfObjects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
      `<< /Length ${pdfText.length} >>\nstream\n${pdfText}\nendstream`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    for (let i = 0; i < pdfObjects.length; i++) { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${pdfObjects[i]}\nendobj\n`; }
    const xref = pdf.length;
    pdf += `xref\n0 ${pdfObjects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<< /Size ${pdfObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    for (const [name, type, content, question, expected] of [
      ['note.txt', 'text/plain', 'The meeting room is called Mulanje.', 'What is the meeting room called? One word.', /mulanje/i],
      ['invoice.pdf', 'application/pdf', pdf, 'What is the invoice total? Digits only.', /88[ ,.]?350/],
    ] as const) {
      const path = `${a.id}/${crypto.randomUUID()}-${name}`;
      must(await a.db.storage.from('omux-user-files').upload(path, new Blob([content], { type }), { contentType: type }));
      const file = must(await a.db.from('stored_files').insert({ owner_id: a.id, object_path: path, original_filename: name, content_type: type, file_size: content.length }).select().single()) as Row;
      const r = await a.chat({ content: question, attachments: [{ id: file.id, name, type }] });
      if (/usage limit/.test(r.error)) warn(`agent reads ${name} was not tested: ${r.error}`);
      else check(`agent reads ${name}`, expected.test(r.message?.content ?? ''), `${r.message?.model}: ${r.message?.content || r.error}`);
      check(`${name} is private`, (await b.db.storage.from('omux-user-files').download(path)).error);
    }
  });

  await group('Live voice', async () => {
    const first = await liveSession(a.call);
    check('session opens', await first.wait((m) => 'setupComplete' in m, 15_000), first.model);
    first.ws.send(JSON.stringify({ realtimeInput: { text: 'Say exactly this sentence and nothing else: Stop, please wait. Tell me, what is the capital city of Malawi?' } }));
    check('voice turn completes', await first.wait((m) => m.serverContent?.turnComplete, 30_000));
    const speech = audioOf(first.log);
    check('speech audio arrives', speech.length > 24_000, `${(speech.length / 24_000).toFixed(1)} s: ${first.log.map((m) => m.serverContent?.outputTranscription?.text ?? '').join('')}`);
    first.ws.close(1000);
    if (process.env.SPEECH_WAV) writeFileSync(process.env.SPEECH_WAV, wav(speech));

    const second = await liveSession(a.call);
    await second.wait((m) => 'setupComplete' in m, 15_000);
    second.ws.send(JSON.stringify({ realtimeInput: { text: 'Tell me a long, detailed story about a fisherman on Lake Malawi. Speak for at least a minute.' } }));
    await second.wait((m) => m.serverContent?.modelTurn, 20_000);
    const mic = toMic(speech);
    let interrupted: Row | null = null;
    let heardAfter = 0;
    const started = Date.now();
    for (let i = 0; i < mic.length + 32_000; i += 640) {
      const frame = new Int16Array(640);
      frame.set(mic.subarray(i, i + 640));
      second.ws.send(JSON.stringify({ realtimeInput: { audio: { data: Buffer.from(frame.buffer).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }));
      await sleep(40);
      if (!interrupted) { interrupted = second.log.find((m) => m.serverContent?.interrupted) ?? null; if (interrupted) heardAfter = Date.now() - started; }
    }
    interrupted ??= await second.wait((m) => m.serverContent?.interrupted, 5000);
    check('speaking over Muxi interrupts it', interrupted, `${heardAfter} ms after speech began`);
    await second.wait((m) => m.serverContent?.inputTranscription?.text, 8000);
    check('user speech is transcribed', second.log.some((m) => m.serverContent?.inputTranscription?.text), second.log.map((m) => m.serverContent?.inputTranscription?.text ?? '').join(''));
    check('sessions can be resumed', second.log.some((m) => m.sessionResumptionUpdate));
    second.ws.close(1000);
  });
  await group('Reading voice', async () => {
    const read = (token: string, body: Row) => fetch(SPEECH_URL, { method: 'POST', headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const token = (await a.db.auth.getSession()).data.session!.access_token;
    for (const voice of Object.keys(READING_VOICES).filter((v) => v !== 'device')) {
      const started = Date.now();
      const res = await read(token, { voice, text: `Order ${Math.floor(Math.random() * 90_000)} & its papers left this morning. Would you like a reminder?` });
      const size = (await res.arrayBuffer()).byteLength;
      check(`${voice} speaks`, res.ok && size > 18_000, `${res.status}, ${(size / 6000).toFixed(1)} s of speech in ${Date.now() - started} ms`);
    }
    check('signed-out people cannot use it', (await read(SUPABASE_ANON_KEY, { text: 'hi' })).status === 401);
  });
} finally {
  await group('Privacy controls', async () => {
    const res = await a.call('export', 'GET');
    const body = res.ok ? await res.json() : null;
    check('data export returns the account data', res.ok && body?.format === 'muxi-export-v1' && body?.account?.email === a.email && Array.isArray(body?.data?.messages), res.ok ? body?.format : await res.text());
    check('data export is not cacheable', res.headers.get('cache-control') === 'no-store');
    const evil = await fetch(`${GATEWAY_URL}/health`, { headers: { Origin: 'https://evil.example' } });
    check('unknown origins are refused', evil.status === 403 && !evil.headers.get('access-control-allow-origin'), String(evil.status));
    const wrong = await a.call('account', 'DELETE', { confirm: 'DELETE', password: 'not-the-password' });
    check('account deletion requires the password', wrong.status === 403, String(wrong.status));
  });
  await group('Account deletion', async () => {
    for (const user of [a, b]) {
      const res = await user.call('account', 'DELETE', { confirm: 'DELETE', password: user.password });
      check('account and data deleted', res.ok, res.ok ? '' : await res.text());
    }
    check('deleted account cannot sign in', (await a.db.auth.signInWithPassword({ email: a.email, password: a.password })).error);
  });
}
finish('Live backend report');
