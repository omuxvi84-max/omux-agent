import { describe, expect, it } from 'vitest';
import { AudioGate, FRAME_SAMPLES, Resampler, level } from '../../src/lib/audioGate';

const tone = (amplitude: number) => Int16Array.from({ length: FRAME_SAMPLES }, (_, i) => Math.sin(i / 4) * amplitude * 32767 * Math.SQRT2);
const run = (gate: AudioGate, amplitude: number, frames: number, speaking = true) => {
  const out = { audible: 0, opened: 0, sent: 0, firstOpen: -1 };
  for (let i = 0; i < frames; i++) {
    const r = gate.push(tone(amplitude), speaking);
    out.sent += r.send.length;
    out.audible += r.send.filter((f) => level(f) > 0).length;
    if (r.opened) { out.opened++; if (out.firstOpen < 0) out.firstOpen = i; }
  }
  return out;
};

describe('AudioGate', () => {
  it('passes the microphone through untouched while Muxi is quiet', () => {
    expect(run(new AudioGate(), 0.01, 10, false).audible).toBe(10);
  });
  it('never sends speaker echo back, even loud echo', () => {
    for (const echo of [0.005, 0.03, 0.08]) {
      const r = run(new AudioGate(), echo, 250);
      expect(r).toMatchObject({ audible: 0, opened: 0, sent: 250 }); // still streams silence
    }
  });
  it('is not fooled when echo starts late because of speaker latency', () => {
    const gate = new AudioGate();
    expect(run(gate, 0.001, 15).opened + run(gate, 0.06, 200).opened).toBe(0);
    run(gate, 0.001, 20, false);
    expect(run(gate, 0.001, 15).opened + run(gate, 0.06, 200).opened).toBe(0);
  });
  it('tolerates natural swings in echo level', () => {
    const gate = new AudioGate();
    run(gate, 0.03, 20);
    let opened = 0;
    for (let i = 0; i < 40; i++) opened += run(gate, i % 2 ? 0.015 : 0.05, 5).opened;
    expect(opened).toBe(0);
  });
  it('opens within 100 ms when the user talks over Muxi, keeping the first syllable', () => {
    const gate = new AudioGate();
    run(gate, 0.02, 50);
    const r = run(gate, 0.2, 10);
    expect(r.opened).toBe(1);
    expect(r.firstOpen).toBeLessThanOrEqual(4);
    expect(r.audible).toBeGreaterThanOrEqual(10); // held-back frames were released too
  });
  it('ignores a single click', () => {
    const gate = new AudioGate();
    run(gate, 0.01, 50);
    expect(run(gate, 0.5, 2).opened + run(gate, 0.01, 20).opened).toBe(0);
  });
  it('closes again after the user goes quiet', () => {
    const gate = new AudioGate();
    run(gate, 0.01, 50);
    run(gate, 0.2, 10);
    run(gate, 0.005, 40);
    expect(run(gate, 0.005, 20).audible).toBe(0);
  });
  it('releases held speech if Muxi finishes just as the user starts', () => {
    const gate = new AudioGate();
    run(gate, 0.01, 50);
    run(gate, 0.2, 2);
    expect(gate.push(tone(0.2), false).send.length).toBeGreaterThan(2);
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
