import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { DEFAULT_VOICE, SPEECH_URL, SUPABASE_ANON_KEY } from './config';
import { supabase } from './supabase';

const FIRST = 140; // short, so the voice starts soon
const REST = 260;
const LONGEST = 580; // the server refuses more than 600
const AHEAD = 2; // pieces fetched while one is playing
const PAUSE_S = 0.3; // between sentences

/** What a person would say: no symbols, code or links, and a stop after every line. */
export function spoken(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, '\n')
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\[\d+\]|【[^】]*】/g, '').replace(/https?:\/\/\S+/g, '')
    .replace(/^[ \t:|-]+$/gm, '').replace(/^[ \t]*\|(.*?)\|?[ \t]*$/gm, (_, row: string) => row.replace(/\s*\|\s*/g, ', '))
    .replace(/^[ \t]*(#{1,6}|>|[-*+])[ \t]+/gm, '').replace(/(\*\*|__|~~|`)/g, '').replace(/(^|\W)[*_]([^*_\n]+)[*_](?=\W|$)/g, '$1$2')
    .split('\n').map((line) => line.trim()).filter((line) => /[\p{L}\p{N}]/u.test(line))
    .map((line) => (/[.!?…:;,]["')\]]*$/.test(line) ? line : `${line}.`))
    .join(' ').replace(/\s+/g, ' ').trim();
}

/** Groups whole sentences. A sentence is only divided if it is too long to send. */
export function pieces(text: string): string[] {
  const out: string[] = [];
  let now = '';
  const add = (part: string) => {
    if (now && now.length + part.length > (out.length ? REST : FIRST)) { out.push(now.trim()); now = ''; }
    now += part;
  };
  const chunks = typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? [...new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text)].map((s) => s.segment)
    : text.split(/(?<=[.!?…])\s+/);
  for (const segment of chunks) {
    let rest = segment;
    while (rest.length > LONGEST) {
      const window = rest.slice(0, LONGEST);
      // Breathe where a reader would: after a clause, otherwise between words.
      const clause = Math.max(...[', ', '; ', ': ', ' – ', ' — '].map((mark) => window.lastIndexOf(mark)));
      const cut = clause > LONGEST / 3 ? clause + 1 : window.lastIndexOf(' ') > 0 ? window.lastIndexOf(' ') : LONGEST;
      add(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    add(rest);
  }
  if (now.trim()) out.push(now.trim());
  return out;
}

/** Where the voice starts and stops, without the silence Edge adds at both ends. */
export function voiced(samples: Float32Array): [number, number] {
  let from = 0;
  let to = samples.length;
  while (from < to && Math.abs(samples[from]) < 0.003) from++;
  while (to > from && Math.abs(samples[to - 1]) < 0.003) to--;
  return [Math.max(0, from - 240), Math.min(samples.length, to + 960)];
}

/** Combines abort signals. AbortSignal.any is missing in some WebViews. */
function together(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const control = new AbortController();
  const stop = () => control.abort();
  for (const s of signals) {
    if (s.aborted) { control.abort(); break; }
    s.addEventListener('abort', stop, { once: true });
  }
  return control.signal;
}

function timed(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === 'function') return AbortSignal.timeout(ms);
  const control = new AbortController();
  setTimeout(() => control.abort(), ms);
  return control.signal;
}

async function fetchSpeech(text: string, voice: string, rate: number, signal: AbortSignal): Promise<ArrayBuffer> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error('signed out');
  const res = await fetch(SPEECH_URL, {
    method: 'POST', signal: together([signal, timed(30_000)]), body: JSON.stringify({ text, voice, rate }),
    headers: { Authorization: `Bearer ${data.session.access_token}`, apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error(`speech returned ${res.status}`);
  return res.arrayBuffer();
}

export type ReadOptions = { voice?: string; rate?: number; signal: AbortSignal; onStart?: () => void };

/**
 * Reads text aloud and resolves when it has finished or was stopped. Must be called from a tap.
 * If an online voice fails part-way, the phone's voice continues from the same sentence.
 */
export async function readAloud(text: string, { voice = DEFAULT_VOICE, rate = 1, signal, onStart }: ReadOptions): Promise<void> {
  const parts = pieces(text);
  let next = 0; // first piece not yet handed to a voice
  if (voice !== 'device') {
    const context = new AudioContext();
    void context.resume().catch(() => {});
    const quit = new AbortController();
    const cancel = together([signal, quit.signal]);
    // A failure is reported when its turn comes, so earlier pieces still play.
    const queue = new Map<number, Promise<ArrayBuffer | null>>();
    const get = (i: number) => {
      if (i < parts.length && !queue.has(i)) queue.set(i, fetchSpeech(parts[i], voice, rate, cancel).catch(() => null));
      return queue.get(i);
    };
    let endsAt = 0;
    let last: Promise<void> = Promise.resolve();
    const silence = () => { void context.close().catch(() => {}); };
    signal.addEventListener('abort', silence, { once: true });
    try {
      for (; next < parts.length && !signal.aborted; next++) {
        for (let i = next; i <= next + AHEAD; i++) void get(i);
        const bytes = await get(next);
        queue.delete(next);
        if (!bytes || signal.aborted) break;
        const audio = await context.decodeAudioData(bytes);
        if (signal.aborted) break;
        const [from, to] = voiced(audio.getChannelData(0));
        if (to <= from) continue;
        const source = context.createBufferSource();
        source.buffer = audio;
        source.connect(context.destination);
        const at = Math.max(context.currentTime + 0.05, endsAt + PAUSE_S);
        const length = (to - from) / audio.sampleRate;
        source.start(at, from / audio.sampleRate, length);
        endsAt = at + length;
        last = new Promise((done) => { source.onended = () => done(); signal.addEventListener('abort', () => done(), { once: true }); });
        if (next === 0) onStart?.();
        // Schedule the following piece before this one runs out, but not far ahead.
        await wait((endsAt - context.currentTime - 1) * 1000, signal);
      }
      await last;
    } catch { /* unreadable audio: the phone's voice takes over */
      await last;
    } finally {
      quit.abort();
      signal.removeEventListener('abort', silence);
      if (!signal.aborted) silence();
    }
  }
  if (signal.aborted || next >= parts.length) return;
  const stop = () => void TextToSpeech.stop().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (; next < parts.length && !signal.aborted; next++) {
      onStart?.();
      await TextToSpeech.speak({ text: parts[next], lang: 'en-US', rate });
    }
  } catch (e) {
    if (!signal.aborted) throw e;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((done) => {
  if (ms <= 0 || signal.aborted) return done();
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); done(); }, { once: true });
});
