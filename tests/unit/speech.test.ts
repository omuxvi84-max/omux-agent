import { beforeEach, describe, expect, it, vi } from 'vitest';

const device = vi.hoisted(() => ({ speak: vi.fn(async (_: { text: string }) => {}), stop: vi.fn(async () => {}) }));
vi.mock('@capacitor-community/text-to-speech', () => ({ TextToSpeech: device }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } } }));
const { pieces, readAloud, spoken, voiced } = await import('../../src/lib/speech');

describe('spoken', () => {
  it('drops everything a person would not say', () => {
    expect(spoken('# Plan\n\n- **Buy** seed [1]\n- See [the guide](https://x.org/a_b)\n\n```js\nlet a;\n```\nDone!')).toBe('Plan. Buy seed. See the guide. Done!');
  });
  it('reads tables as lists and keeps ordinary symbols', () => {
    expect(spoken('| Crop | Price |\n|---|---|\n| Maize | K500 |')).toBe('Crop, Price. Maize, K500.');
    expect(spoken('2 * 3 is 6, and my_file_name stays.')).toBe('2 * 3 is 6, and my_file_name stays.');
  });
});

describe('pieces', () => {
  const prose = 'Rain is expected this week. Plant early! Prices rose 3.5 percent, to 500 kwacha. Will it last? '.repeat(12).trim();
  it('never cuts a sentence and loses nothing', () => {
    const all = pieces(prose);
    expect(all.join(' ')).toBe(prose);
    for (const p of all) expect(p).toMatch(/[.!?]$/);
    expect(all[0].length).toBeLessThanOrEqual(140);
  });
  it('divides an endless sentence after a clause, within the server limit', () => {
    const long = `${'we walked past the market, over the bridge and on to the lake, '.repeat(30)}and slept.`;
    const all = pieces(long);
    expect(all.join(' ')).toBe(long);
    for (const p of all) expect(p.length).toBeLessThanOrEqual(600);
    for (const p of all.slice(0, -1)) expect(p).toMatch(/,$/);
    expect(pieces('x'.repeat(2000)).join('')).toHaveLength(2000);
  });
});

it('trims silence but keeps the edges of words', () => {
  const s = new Float32Array(24_000);
  s.fill(0.2, 6000, 12_000);
  expect(voiced(s)).toEqual([5760, 12_960]);
  const [from, to] = voiced(new Float32Array(100));
  expect(to - from).toBeLessThanOrEqual(100);
});

describe('readAloud', () => {
  const text = 'This is the first sentence, and it is long enough to be sent to the voice on its own, without company. '
    + 'This is the second sentence, and it is also long enough that it has to travel to the voice separately. '
    + 'This is the third sentence, which ends the text.';
  let played: number;
  let closed: number;
  beforeEach(() => {
    played = closed = 0;
    device.speak.mockClear();
    vi.stubGlobal('AudioContext', class {
      currentTime = 0;
      destination = {};
      resume = async () => {};
      close = async () => { closed++; };
      decodeAudioData = async () => ({ sampleRate: 24_000, getChannelData: () => new Float32Array(2400).fill(0.2) });
      createBufferSource = () => { const s: any = { connect() {}, start: () => { played++; setTimeout(() => s.onended(), 5); } }; return s; };
    });
  });
  const parts = pieces(text);
  const answer = (ok: (body: string) => boolean) => vi.stubGlobal('fetch', vi.fn(async (_: string, init: any) => (ok(JSON.parse(init.body).text) ? new Response(new Uint8Array(8)) : new Response('{}', { status: 502 }))));

  it('plays every piece with the online voice', async () => {
    answer(() => true);
    const onStart = vi.fn();
    await readAloud(text, { signal: new AbortController().signal, onStart });
    expect(parts.length).toBeGreaterThan(1);
    expect(played).toBe(parts.length);
    expect(onStart).toHaveBeenCalledOnce();
    expect(device.speak).not.toHaveBeenCalled();
    expect(closed).toBe(1);
  });
  it("continues with the phone's voice from the sentence that failed", async () => {
    answer((body) => body === parts[0]);
    await readAloud(text, { signal: new AbortController().signal });
    expect(played).toBe(1);
    expect(device.speak.mock.calls.map(([o]) => o.text)).toEqual(parts.slice(1));
  });
  it('stops at once and never falls back after a stop', async () => {
    answer(() => true);
    const control = new AbortController();
    await readAloud(text, { signal: control.signal, onStart: () => control.abort() });
    expect(played).toBe(1);
    expect(device.speak).not.toHaveBeenCalled();
    expect(closed).toBe(1);
  });
});
