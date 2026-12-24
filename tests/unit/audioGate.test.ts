import { describe, expect, it } from 'vitest';
import { AudioGate, FRAME_SAMPLES, Resampler, level } from '../../src/lib/audioGate';

const tone = (amplitude: number) => Int16Array.from({ length: FRAME_SAMPLES }, (_, i) => Math.sin(i / 4) * amplitude * 32767 * Math.SQRT2);
const LEAK = 0.2; // share of playback that gets back into the microphone
type Out = { audible: number; opened: number; sent: number; firstOpen: number };
/** Plays `playback` for some frames while the microphone hears its echo plus `voice`. */
const run = (gate: AudioGate, frames: number, playback: number, voice = 0, leak = LEAK, speaking = true): Out => {
  const out: Out = { audible: 0, opened: 0, sent: 0, firstOpen: -1 };
  for (let i = 0; i < frames; i++) {
    const r = gate.push(tone(Math.hypot(playback * leak, voice)), speaking, playback);
    out.sent += r.send.length;
    out.audible += r.send.filter((f) => level(f) > 0).length;
    if (r.opened) { out.opened++; if (out.firstOpen < 0) out.firstOpen = i; }
  }
  return out;
};

describe('AudioGate', () => {
  it('passes the microphone through untouched while Muxi is quiet', () => {
    expect(run(new AudioGate(), 10, 0, 0.01, LEAK, false).audible).toBe(10);
  });
  it('never sends speaker echo back, even loud echo', () => {
    for (const leak of [0.02, 0.2, 0.8]) expect(run(new AudioGate(), 250, 0.2, 0, leak)).toMatchObject({ audible: 0, opened: 0, sent: 250 });
  });
  // The reported fault: Muxi paused for breath, then its next words counted as an interruption.
  it('is not interrupted by its own voice after a pause of any length', () => {
    for (const pause of [10, 25, 50, 100, 400]) {
      const gate = new AudioGate();
      run(gate, 100, 0.25);
      run(gate, pause, 0);
      expect(run(gate, 100, 0.25).opened, `${pause * 20} ms pause`).toBe(0);
    }
  });
  it('is not interrupted when Muxi gets louder', () => {
    const gate = new AudioGate();
    run(gate, 60, 0.05);
    expect(run(gate, 100, 0.4).opened).toBe(0);
  });
  it('copes with natural syllables and echo that arrives late', () => {
    for (const delay of [0, 5, 12]) {
      const gate = new AudioGate();
      const loudness = Array.from({ length: 1500 }, (_, i) => (Math.sin(i / 90) > -0.8 ? 0.02 + 0.3 * Math.abs(Math.sin(i / 7) * Math.sin(i / 31)) : 0));
      let opened = 0;
      loudness.forEach((now, i) => { if (gate.push(tone((loudness[i - delay] ?? 0) * LEAK), true, now).opened) opened++; });
      expect(opened, `${delay * 20} ms late`).toBe(0);
    }
  });
  it('opens within 150 ms when the user talks over Muxi, keeping the first syllable', () => {
    const gate = new AudioGate();
    run(gate, 50, 0.1);
    const r = run(gate, 10, 0.1, 0.2);
    expect(r.opened).toBe(1);
    expect(r.firstOpen).toBeLessThanOrEqual(6);
    expect(r.audible).toBeGreaterThanOrEqual(10); // held-back frames were released too
  });
  it('lets the user in easily while Muxi pauses', () => {
    const gate = new AudioGate();
    run(gate, 50, 0.3);
    run(gate, 30, 0);
    expect(run(gate, 10, 0, 0.04).opened).toBe(1);
  });
  it('ignores a single click', () => {
    const gate = new AudioGate();
    run(gate, 50, 0.1);
    expect(run(gate, 3, 0.1, 0.5).opened + run(gate, 20, 0.1).opened).toBe(0);
  });
  it('learns from a mistake, for example after the volume is turned up', () => {
    const gate = new AudioGate();
    run(gate, 60, 0.2, 0, 0.1);
    expect(run(gate, 40, 0.2, 0, 0.5).opened).toBe(1);
    gate.mistaken();
    expect(run(gate, 200, 0.2, 0, 0.5).opened).toBe(0);
    expect(run(gate, 20, 0.2, 0.5, 0.5).opened).toBe(1); // a person can still get through
  });
  it('closes again after the user goes quiet', () => {
    const gate = new AudioGate();
    run(gate, 50, 0.1);
    run(gate, 10, 0.1, 0.2);
    run(gate, 40, 0.1);
    expect(run(gate, 20, 0.1).audible).toBe(0);
  });
  it('releases held speech if Muxi finishes just as the user starts', () => {
    const gate = new AudioGate();
    run(gate, 50, 0.1);
    run(gate, 2, 0.1, 0.2);
    expect(gate.push(tone(0.2), false, 0).send.length).toBeGreaterThan(2);
  });
});

it('resamples 48 kHz and 44.1 kHz to 16 kHz without drifting', () => {
  for (const rate of [48_000, 44_100, 16_000]) {
    const r = new Resampler(rate);
    let n = 0;
    for (let i = 0; i < 50; i++) n += r.push(new Float32Array(rate / 50).fill(0.5)).length;
    expect(Math.abs(n - 16_000)).toBeLessThanOrEqual(1);
  }
});
