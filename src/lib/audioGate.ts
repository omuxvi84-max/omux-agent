// Decides what the microphone may send while Muxi is talking.
//
// Browser echo cancellation removes most of Muxi's own voice, but on phone
// speakers a residue leaks back. Sending it makes Gemini hear itself and cut
// its own reply off. So while Muxi speaks the gate sends silence, learns how
// loud the residue is, and opens only for sound clearly above it.
//
//   closed --voice for OPEN_MS--> open --quiet for HOLD_MS--> closed

export const FRAME_MS = 20;
export const FRAME_SAMPLES = 320; // 20 ms at 16 kHz
const OPEN_MS = 80;
const HOLD_MS = 700;
const PRE_ROLL_MS = 240;
// The first reply calibrates for longer: speaker latency delays its echo.
const FIRST_CALIBRATE_MS = 600;
const CALIBRATE_MS = 200;
const MIN_LEVEL = 0.02; // quiet speech at arm's length
const RATIO = 2.5; // ~8 dB above the learned residue

export type GateResult = { send: Int16Array[]; opened: boolean; closed: boolean };

export function level(frame: Int16Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / (frame.length || 1)) / 32768;
}

export class AudioGate {
  private residue = 0;
  private calibrated = false;
  private speakingMs = 0;
  private loudMs = 0;
  private quietMs = 0;
  private open = false;
  private held: Int16Array[] = [];

  push(frame: Int16Array, muxiSpeaking: boolean): GateResult {
    if (!muxiSpeaking) {
      const closed = this.open;
      if (this.speakingMs > FIRST_CALIBRATE_MS) this.calibrated = true;
      // Anything already held back is the start of the user's sentence.
      const send = this.loudMs > 0 && !this.open ? [...this.held, frame] : [frame];
      this.speakingMs = this.loudMs = this.quietMs = 0;
      this.open = false;
      this.held = [];
      return { send, opened: false, closed };
    }

    const now = level(frame);
    this.speakingMs += FRAME_MS;
    const calibrating = this.speakingMs <= (this.calibrated ? CALIBRATE_MS : FIRST_CALIBRATE_MS);
    const loud = now > Math.max(MIN_LEVEL, this.residue * RATIO);

    if (this.open) {
      this.quietMs = loud ? 0 : this.quietMs + FRAME_MS;
      if (this.quietMs < HOLD_MS) return { send: [frame], opened: false, closed: false };
      this.open = false;
      this.loudMs = this.quietMs = 0;
      return { send: [frame], opened: false, closed: true };
    }

    this.held.push(frame);
    if (this.held.length > PRE_ROLL_MS / FRAME_MS) this.held.shift();

    if (calibrating || !loud) {
      // Rise quickly, fall slowly: a pause in Muxi's speech must not lower the bar.
      this.residue = now > this.residue ? this.residue * 0.5 + now * 0.5 : this.residue * 0.98 + now * 0.02;
      this.loudMs = 0;
      return { send: [new Int16Array(frame.length)], opened: false, closed: false };
    }
    this.loudMs += FRAME_MS;
    if (this.loudMs < OPEN_MS) return { send: [new Int16Array(frame.length)], opened: false, closed: false };

    this.open = true;
    this.quietMs = 0;
    const send = this.held;
    this.held = [];
    return { send, opened: true, closed: false };
  }
}

// Averages neighbouring samples while downsampling so high frequencies do not alias.
export class Resampler {
  private pending: number[] = [];
  private position = 0;
  constructor(private from: number, private to = 16_000) {}
  push(input: Float32Array): Int16Array {
    for (const s of input) this.pending.push(s);
    const step = this.from / this.to;
    const out: number[] = [];
    while (this.position + step <= this.pending.length) {
      const start = Math.floor(this.position);
      const end = Math.max(start + 1, Math.floor(this.position + step));
      let sum = 0;
      for (let i = start; i < end; i++) sum += this.pending[i];
      const v = Math.max(-1, Math.min(1, sum / (end - start)));
      out.push(v < 0 ? v * 0x8000 : v * 0x7fff);
      this.position += step;
    }
    const used = Math.floor(this.position);
    this.pending.splice(0, used);
    this.position -= used;
    return Int16Array.from(out);
  }
}
