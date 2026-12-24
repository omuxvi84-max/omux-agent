// Decides what the microphone may send while Muxi is talking.
//
// Browser echo cancellation removes most of Muxi's own voice, but on phone
// speakers a residue leaks back. Sending it makes Gemini hear itself and cut
// its own reply off. Loudness alone cannot tell that echo from a person: speech
// swings between whispers, shouts and pauses. So the gate compares the
// microphone with what the speaker has just played, learns how much of it leaks
// back, and opens only for sound clearly above that.
//
//   closed --voice for OPEN_MS--> open --quiet for HOLD_MS--> closed

export const FRAME_MS = 20;
export const FRAME_SAMPLES = 320; // 20 ms at 16 kHz
const OPEN_MS = 120;
const HOLD_MS = 700;
const PRE_ROLL_MS = 300;
const LEARN_MS = 600; // of audible playback, before anyone can interrupt the first reply
// Echo arrives late: speaker buffers, the room, Bluetooth.
const ECHO_WINDOW_MS = 400;
const AUDIBLE = 0.01; // playback quieter than this says nothing about the echo
const MIN_LEVEL = 0.02; // quiet speech at arm's length
const RATIO = 2.5; // ~8 dB above the expected echo

export type GateResult = { send: Int16Array[]; opened: boolean; closed: boolean };

export function level(frame: Int16Array): number {
  let sum = 0;
  for (const s of frame) sum += s * s;
  return Math.sqrt(sum / (frame.length || 1)) / 32768;
}

export class AudioGate {
  private leak = 0; // microphone level as a share of playback level
  private learnedMs = 0;
  private played: number[] = [];
  private loudMs = 0;
  private quietMs = 0;
  private open = false;
  private openLeak = 0;
  private held: Int16Array[] = [];

  /** `playback` is the level the speaker is playing now, on the same scale as `level`. */
  push(frame: Int16Array, muxiSpeaking: boolean, playback: number): GateResult {
    if (!muxiSpeaking) {
      const closed = this.open;
      // Anything already held back is the start of the user's sentence.
      const send = this.loudMs > 0 && !this.open ? [...this.held, frame] : [frame];
      this.loudMs = this.quietMs = 0;
      this.open = false;
      this.held = [];
      this.played = [];
      return { send, opened: false, closed };
    }

    const now = level(frame);
    this.played.push(playback);
    if (this.played.length > ECHO_WINDOW_MS / FRAME_MS) this.played.shift();
    const recent = Math.max(...this.played);
    const audible = recent > AUDIBLE;
    const learning = this.learnedMs < LEARN_MS;
    if (audible && learning) this.learnedMs += FRAME_MS;
    const loud = now > Math.max(MIN_LEVEL, recent * this.leak * RATIO);

    if (this.open) {
      if (audible) this.openLeak = Math.max(this.openLeak, now / recent);
      this.quietMs = loud ? 0 : this.quietMs + FRAME_MS;
      if (this.quietMs < HOLD_MS) return { send: [frame], opened: false, closed: false };
      this.open = false;
      this.loudMs = this.quietMs = 0;
      return { send: [frame], opened: false, closed: true };
    }

    this.held.push(frame);
    if (this.held.length > PRE_ROLL_MS / FRAME_MS) this.held.shift();

    if (learning || !loud) {
      // Rise quickly, fall slowly. Pauses teach nothing, so they must not lower the bar.
      if (audible) {
        const share = now / recent;
        this.leak = share > this.leak ? (this.leak + share) / 2 : this.leak * 0.99 + share * 0.01;
      }
      this.loudMs = 0;
      return { send: [new Int16Array(frame.length)], opened: false, closed: false };
    }
    this.loudMs += FRAME_MS;
    if (this.loudMs < OPEN_MS) return { send: [new Int16Array(frame.length)], opened: false, closed: false };

    this.open = true;
    this.quietMs = 0;
    this.openLeak = audible ? now / recent : 0;
    const send = this.held;
    this.held = [];
    return { send, opened: true, closed: false };
  }

  /** Gemini heard nobody, so that sound was echo or noise. Expect it from now on. */
  mistaken() {
    if (!this.open) return;
    this.leak = Math.max(this.leak, Math.min(1, (this.openLeak / RATIO) * 1.2));
    this.open = false;
    this.loudMs = this.quietMs = 0;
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
