// Reads text aloud with Microsoft Edge voices. Kept apart from the main gateway:
// Edge's read-aloud service is not an official API and can change without notice,
// and that must never take chat or live voice down. The app falls back to the
// phone's own voice whenever this returns an error.
//
//   POST /muxi-speech  { text, voice, rate? }  ->  audio/mpeg
import { Buffer } from 'node:buffer';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'npm:msedge-tts@2.1.1';

// The "Multilingual" versions of these voices take 5 to 7 seconds a sentence; these take 1 to 3.
const VOICES = new Set([
  'en-US-AvaNeural', 'en-US-EmmaNeural', 'en-US-BrianNeural',
  'en-GB-SoniaNeural', 'en-GB-RyanNeural', 'en-KE-AsiliaNeural', 'en-KE-ChilembaNeural',
]);
const MAX = 600; // the app sends a few sentences at a time
const KNOWN_ORIGINS = [
  'https://localhost', 'capacitor://localhost', 'http://localhost',
  'http://localhost:5173', 'http://localhost:4173', 'http://127.0.0.1:5173', 'http://127.0.0.1:4173',
  'https://omuxvi84-max.github.io', 'https://omux-agent.vercel.app',
];
const env = (name: string) => Deno.env.get(name) ?? '';
const originOf = (req: Request) => (req.headers.get('origin') ?? '').trim().replace(/\/$/, '');
function allowedOrigins(): Set<string> {
  const configured = env('APP_ORIGIN').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
  return new Set([...configured, ...KNOWN_ORIGINS]);
}
function originAllowed(req: Request): boolean {
  const origin = originOf(req);
  return !origin || allowedOrigins().has(origin);
}
function corsHeaders(req: Request): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Max-Age': '600', 'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  };
  const origin = originOf(req);
  if (origin && allowedOrigins().has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}
const fail = (req: Request, status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { ...corsHeaders(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const xml = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Supabase's runtime cannot complete this WebSocket upgrade with its built-in client or
// with `ws`, so the few parts of the protocol needed here are spoken directly over TLS.
class Socket {
  private buffer = new Uint8Array(0);
  private constructor(private conn: Deno.TlsConn) {}

  static async open(address: string): Promise<Socket> {
    const url = new URL(address);
    const conn = await Deno.connectTls({ hostname: url.hostname, port: 443 });
    const socket = new Socket(conn);
    try {
      await socket.write(encoder.encode([
        `GET ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`, 'Upgrade: websocket', 'Connection: Upgrade',
        `Sec-WebSocket-Key: ${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))}`, 'Sec-WebSocket-Version: 13',
        'Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0', '', '',
      ].join('\r\n')));
      let head = '';
      while (!head.endsWith('\r\n\r\n')) {
        if (head.length > 8192) throw new Error('bad handshake');
        head += String.fromCharCode((await socket.take(1))[0]);
      }
      if (!/^HTTP\/1\.1 101 /.test(head)) throw new Error(`handshake refused: ${head.slice(0, 60)}`);
      return socket;
    } catch (e) { socket.close(); throw e; }
  }

  private async write(data: Uint8Array) { for (let at = 0; at < data.length;) at += await this.conn.write(data.subarray(at)); }

  private async take(n: number): Promise<Uint8Array> {
    while (this.buffer.length < n) {
      const chunk = new Uint8Array(32_768);
      const got = await this.conn.read(chunk);
      if (!got) throw new Error('connection closed early');
      const next = new Uint8Array(this.buffer.length + got);
      next.set(this.buffer);
      next.set(chunk.subarray(0, got), this.buffer.length);
      this.buffer = next;
    }
    const out = this.buffer.slice(0, n);
    this.buffer = this.buffer.subarray(n);
    return out;
  }

  async send(data: Uint8Array, opcode = 1) {
    const size = data.length;
    const head = size < 126 ? [size] : size < 65_536 ? [126, size >> 8, size & 255] : [127, 0, 0, 0, 0, size >>> 24, (size >> 16) & 255, (size >> 8) & 255, size & 255];
    head[0] |= 128; // clients must mask
    const mask = crypto.getRandomValues(new Uint8Array(4));
    const frame = new Uint8Array(1 + head.length + 4 + size);
    frame[0] = 128 | opcode;
    frame.set(head, 1);
    frame.set(mask, 1 + head.length);
    for (let i = 0; i < size; i++) frame[5 + head.length + i] = data[i] ^ mask[i & 3];
    await this.write(frame);
  }

  /** The next whole message. Pings are answered on the way. */
  async receive(): Promise<{ text: boolean; data: Uint8Array }> {
    const parts: Uint8Array[] = [];
    let text = false;
    for (;;) {
      const [first, second] = await this.take(2);
      const opcode = first & 15;
      let size = second & 127;
      if (size === 126) { const b = await this.take(2); size = (b[0] << 8) | b[1]; }
      else if (size === 127) { const b = await this.take(8); size = new DataView(b.buffer).getUint32(4); }
      if (size > 4_000_000) throw new Error('frame too large');
      const data = await this.take(size);
      if (opcode === 8) throw new Error(`closed by server: ${decoder.decode(data.subarray(2))}`);
      if (opcode === 9) { await this.send(data, 10); continue; }
      if (opcode === 10) continue;
      if (opcode) text = opcode === 1;
      parts.push(data);
      if (first & 128) return { text, data: Buffer.concat(parts) };
    }
  }

  close() { try { this.conn.close(); } catch { /* already closed */ } }
}

async function speak(text: string, voice: string, rate: number): Promise<Uint8Array> {
  // The library keeps up with the access token Edge expects.
  const url: string = await (MsEdgeTTS as any).getSynthUrl();
  const socket = await Socket.open(url);
  // Edge sends audio while it is still speaking, so only a silence means it is stuck.
  const stuck = () => setTimeout(() => socket.close(), 8_000);
  const limit = setTimeout(() => socket.close(), 25_000);
  let timer = stuck();
  try {
    const now = new Date().toISOString();
    await socket.send(encoder.encode(`X-Timestamp:${now}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${JSON.stringify({
      context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' }, outputFormat: OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3 } } },
    })}`));
    const percent = Math.round((rate - 1) * 100);
    await socket.send(encoder.encode(`X-RequestId:${crypto.randomUUID().replaceAll('-', '')}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${now}\r\nPath:ssml\r\n\r\n`
      + `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${voice.slice(0, 5)}'><voice name='${voice}'><prosody rate='${percent < 0 ? '' : '+'}${percent}%'>${xml(text)}</prosody></voice></speak>`));
    const audio: Uint8Array[] = [];
    for (;;) {
      const message = await socket.receive();
      clearTimeout(timer);
      timer = stuck();
      if (message.text) {
        // Only this marker means the whole text was spoken; anything else is a cut-off.
        if (decoder.decode(message.data).includes('Path:turn.end')) break;
        continue;
      }
      const head = (message.data[0] << 8) | message.data[1];
      if (decoder.decode(message.data.subarray(2, 2 + head)).includes('Path:audio')) audio.push(message.data.subarray(2 + head));
    }
    const all = Buffer.concat(audio);
    if (!all.length) throw new Error('no audio came back');
    return all;
  } finally {
    clearTimeout(timer);
    clearTimeout(limit);
    socket.close();
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    if (!originAllowed(req)) return fail(req, 403, 'Origin not allowed');
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (!originAllowed(req)) return fail(req, 403, 'Origin not allowed');
  if (req.method !== 'POST') return fail(req, 405, 'Not found');
  const auth = req.headers.get('authorization') ?? '';
  if (!auth) return fail(req, 401, 'Please sign in');
  // Counts the request and proves the caller is signed in: it returns false without a user.
  const allowed = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/consume_rate_limit`, {
    method: 'POST', headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ bucket_name: 'speech', max_per_minute: 40 }),
  }).catch(() => null);
  if (!allowed) return fail(req, 503, 'Speech is unavailable right now');
  if (!allowed.ok) return fail(req, 401, 'Please sign in again');
  if (await allowed.json() !== true) return fail(req, 429, 'Too many requests. Wait a minute and try again.');

  const body = await req.json().catch(() => ({}));
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > MAX) return fail(req, 400, `Send between 1 and ${MAX} characters`);
  const voice = VOICES.has(body.voice) ? body.voice : 'en-US-AvaNeural';
  const rate = Math.min(1.5, Math.max(0.7, Number(body.rate) || 1));
  const started = Date.now();
  // A second try only helps after a quick failure; after a long wait the phone's voice is better.
  for (let attempt = 0; attempt < 2 && Date.now() - started < 4_000; attempt++) {
    try {
      const audio = await speak(text, voice, rate);
      return new Response(audio as BodyInit, { headers: { ...corsHeaders(req), 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' } });
    } catch (e) {
      console.warn(JSON.stringify({ event: 'edge_speech_failed', attempt, detail: (e instanceof Error ? e.message : String(e)).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]').slice(0, 160) }));
    }
  }
  return fail(req, 502, 'This voice is unavailable right now');
});
