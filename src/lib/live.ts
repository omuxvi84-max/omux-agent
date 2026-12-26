import { App as Native } from '@capacitor/app';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { Capacitor } from '@capacitor/core';
import { AudioGate, FRAME_SAMPLES, Resampler, level } from './audioGate';
import { requestLiveToken } from './api';

export type LiveState = 'connecting' | 'listening' | 'speaking' | 'reconnecting' | 'closed';
export type LiveHandlers = {
  onState: (state: LiveState) => void;
  /** Running captions for the current exchange. */
  onCaption: (user: string, muxi: string) => void;
  /** A finished exchange, ready to be stored in the conversation. */
  onTurn: (user: string, muxi: string) => void;
  onEnd: (error?: string) => void;
};
export type LiveOptions = { language: 'en' | 'ny'; conversationId?: string; agentId?: string | null; voice?: string };

const ENDPOINT = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const OUTPUT_RATE = 24_000;
// Lower, never silent: if it was only a cough, the sentence must stay audible.
const DUCKED = 0.4;
const CONFIRM_MS = 1500;
// Audio kept in hand so a slow network does not leave holes inside words.
const LEAD_S = 0.12;
const REFILL_S = 0.3;
const ECHO_TAIL_MS = 250; // sound still in the room after playback ends

function encode(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function decode(data: string): Float32Array<ArrayBuffer> {
  const raw = atob(data);
  const out = new Float32Array(raw.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = (((raw.charCodeAt(i * 2) | (raw.charCodeAt(i * 2 + 1) << 8)) << 16) >> 16) / 32768;
  return out;
}

/** Plays model audio gaplessly and can be silenced at once. */
class Player {
  private sources = new Set<AudioBufferSourceNode>();
  private gain: GainNode;
  private meter: AnalyserNode;
  private samples = new Float32Array(1024);
  private nextAt = 0;
  private fresh = true;
  constructor(private context: AudioContext) {
    this.gain = context.createGain();
    this.meter = context.createAnalyser();
    this.meter.fftSize = this.samples.length;
    this.gain.connect(this.meter).connect(context.destination);
  }
  get playing() { return this.sources.size > 0; }
  /** How loud the speaker is right now. */
  get level() {
    this.meter.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const s of this.samples) sum += s * s;
    return Math.sqrt(sum / this.samples.length);
  }
  add(samples: Float32Array<ArrayBuffer>) {
    if (!samples.length) return;
    const buffer = this.context.createBuffer(1, samples.length, OUTPUT_RATE);
    buffer.copyToChannel(samples, 0);
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    // Running dry in the middle of a reply means the network is slow: collect more before going on.
    if (this.nextAt <= this.context.currentTime + 0.005) this.nextAt = this.context.currentTime + (this.fresh ? LEAD_S : REFILL_S);
    this.fresh = false;
    source.start(this.nextAt);
    this.nextAt += buffer.duration;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
  }
  /** The reply is complete, so the next audio starts a new one. */
  finish() { this.fresh = true; }
  volume(v: number) { this.gain.gain.setTargetAtTime(v, this.context.currentTime, 0.02); }
  clear() {
    for (const s of this.sources) { s.onended = null; try { s.stop(); } catch { /* not started */ } }
    this.sources.clear();
    this.nextAt = 0;
    this.fresh = true;
    this.volume(1);
  }
}

export class LiveSession {
  private socket?: WebSocket;
  private context?: AudioContext;
  private player?: Player;
  private stream?: MediaStream;
  private gate = new AudioGate();
  private resampler?: Resampler;
  private pending = new Int16Array(0);
  private ready = false;
  private ended = false;
  private retries = 0;
  private handle = '';
  private userText = '';
  private muxiText = '';
  private confirm = 0;
  private lastPlayed = 0;
  private replying = false;
  private moveBy = 0; // when set, Gemini is about to close this connection
  private ticker = 0;
  private state?: LiveState;
  private wake?: WakeLockSentinel;
  private resumeApp?: { remove: () => Promise<void> };
  muted = false;

  /** 0 to 1: how loud whoever is talking is right now. Drives the animation. */
  get energy() { return Math.min(1, (this.player?.playing ? this.player.level : this.muted ? 0 : this.heard) * 6); }
  private heard = 0;

  constructor(private options: LiveOptions, private on: LiveHandlers) {}

  /** Must be called from a tap: browsers only unlock audio then. */
  async start() {
    this.setState('connecting');
    try {
      this.context = new AudioContext();
      void this.context.resume();
      // Ask for the microphone first; an idle Gemini socket is cut off after two minutes.
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.ended) return this.release();
      this.player = new Player(this.context);
      this.resampler = new Resampler(this.context.sampleRate);
      await this.context.audioWorklet.addModule(`${import.meta.env.BASE_URL}mic-worklet.js`);
      if (this.ended) return this.release();
      const mic = new AudioWorkletNode(this.context, 'mic-capture', { numberOfOutputs: 0 });
      mic.port.onmessage = (e: MessageEvent<Float32Array>) => this.capture(e.data);
      this.context.createMediaStreamSource(this.stream).connect(mic);
      document.addEventListener('visibilitychange', this.onVisible);
      this.ticker = window.setInterval(() => this.tick(), 100);
      // Keep the conversation alive in the background and when another app is in front.
      void KeepAwake.keepAwake().catch(() => {});
      void this.lockScreen();
      if (Capacitor.isNativePlatform()) {
        const listener = Native.addListener('appStateChange', ({ isActive }) => { if (isActive) void this.resumeAudio(); });
        this.resumeApp = { remove: async () => { const l = await listener; await l.remove(); } };
      }
      await this.connect();
    } catch (e) {
      this.end(friendly(e));
    }
  }

  stop() { this.end(); }

  private setState(state: LiveState) {
    if (state === this.state) return;
    this.state = state;
    this.on.onState(state);
  }

  private tick() {
    if (!this.ready) return;
    this.setState(this.player?.playing ? 'speaking' : 'listening');
    // Change connections between sentences rather than in the middle of one.
    if (this.moveBy && ((!this.replying && !this.player?.playing && !this.userText) || performance.now() > this.moveBy)) this.move();
  }

  private move() {
    const old = this.socket;
    this.moveBy = 0;
    this.retries = 0;
    void this.reconnect();
    old?.close(1000);
  }

  private onVisible = () => {
    if (document.hidden) return;
    void this.resumeAudio();
    void this.lockScreen();
  };

  private async lockScreen() {
    try { this.wake = await navigator.wakeLock?.request('screen'); } catch { /* unsupported or denied */ }
  }

  private async resumeAudio() {
    if (this.ended) return;
    if (this.context?.state === 'suspended') await this.context.resume().catch(() => {});
  }

  private async connect() {
    const { token, model } = await requestLiveToken({ ...this.options, handle: this.handle || undefined });
    if (this.ended) return;
    const socket = new WebSocket(`${ENDPOINT}?access_token=${encodeURIComponent(token)}`);
    this.socket = socket;
    const giveUp = setTimeout(() => { if (socket.readyState !== WebSocket.OPEN) socket.close(); }, 8_000);
    // The configuration is locked inside the token; the first frame only has to name the model.
    socket.onopen = () => {
      clearTimeout(giveUp);
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ setup: { model: `models/${model}` } }));
    };
    // Frames arrive as Blobs. Chain them so audio never plays out of order.
    let chain = Promise.resolve();
    socket.onmessage = (e) => {
      chain = chain.then(async () => {
        const text = typeof e.data === 'string' ? e.data : await (e.data as Blob).text();
        if (socket !== this.socket || this.ended || !text.trim()) return;
        try { this.receive(JSON.parse(text)); } catch { /* ignore a torn frame */ }
      }).catch(() => {});
    };
    socket.onclose = () => { clearTimeout(giveUp); if (socket === this.socket && !this.ended) void this.reconnect(); };
  }

  private async reconnect() {
    this.ready = this.replying = false;
    this.moveBy = 0;
    this.socket = undefined;
    this.player?.finish();
    if (this.retries++ >= 3) return this.end('The voice connection was lost. Tap the microphone to start again.');
    this.setState('reconnecting');
    await new Promise((r) => setTimeout(r, this.retries * 600));
    if (this.ended) return;
    try { await this.connect(); } catch (e) { this.end(friendly(e)); }
  }

  private receive(message: any) {
    if (message.setupComplete) {
      this.ready = true;
      this.setState('listening');
      return;
    }
    if (message.sessionResumptionUpdate?.resumable && message.sessionResumptionUpdate.newHandle) {
      this.handle = message.sessionResumptionUpdate.newHandle;
    }
    if (message.goAway) {
      const left = parseFloat(message.goAway.timeLeft) || 5;
      this.moveBy ||= performance.now() + Math.max(0, left - 2) * 1000;
    }
    const content = message.serverContent;
    if (!content) return;
    this.retries = 0;
    if (content.interrupted) {
      clearTimeout(this.confirm);
      this.player?.clear();
      this.replying = false;
      this.finishTurn();
    }
    if (content.inputTranscription?.text) {
      // New speech after a reply means the previous exchange is over.
      if (this.muxiText) this.finishTurn();
      this.userText += content.inputTranscription.text;
    }
    if (content.outputTranscription?.text) this.muxiText += content.outputTranscription.text;
    if (content.inputTranscription || content.outputTranscription) this.on.onCaption(this.userText.trim(), this.muxiText.trim());
    for (const part of content.modelTurn?.parts ?? []) {
      if (part.inlineData?.mimeType?.startsWith('audio/pcm')) { this.replying = true; this.player?.add(decode(part.inlineData.data)); }
    }
    if (content.generationComplete || content.turnComplete) { this.replying = false; this.player?.finish(); }
    if (content.turnComplete) this.finishTurn();
  }

  private finishTurn() {
    const user = this.userText.trim();
    const muxi = this.muxiText.trim();
    this.userText = this.muxiText = '';
    if (user || muxi) this.on.onTurn(user, muxi);
  }

  private capture(samples: Float32Array) {
    if (!this.resampler) return;
    const fresh = this.resampler.push(samples);
    const joined = new Int16Array(this.pending.length + fresh.length);
    joined.set(this.pending);
    joined.set(fresh, this.pending.length);
    let at = 0;
    for (; at + FRAME_SAMPLES <= joined.length; at += FRAME_SAMPLES) this.frame(joined.slice(at, at + FRAME_SAMPLES));
    this.pending = joined.slice(at);
  }

  private frame(frame: Int16Array) {
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return;
    // Muting sends silence, which also stops Gemini closing an idle session.
    if (this.muted) return this.send(new Int16Array(frame.length));
    this.heard = level(frame);
    const now = performance.now();
    if (this.player?.playing) this.lastPlayed = now;
    const result = this.gate.push(frame, this.lastPlayed > 0 && now - this.lastPlayed < ECHO_TAIL_MS, this.player?.level ?? 0);
    if (result.opened) {
      // Go quiet immediately; Gemini confirms with `interrupted`. If it was only a cough, carry on.
      this.player?.volume(DUCKED);
      clearTimeout(this.confirm);
      this.confirm = window.setTimeout(() => { this.player?.volume(1); this.gate.mistaken(); }, CONFIRM_MS);
    }
    for (const f of result.send) this.send(f);
  }

  private send(pcm: Int16Array) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ realtimeInput: { audio: { data: encode(pcm), mimeType: 'audio/pcm;rate=16000' } } }));
  }

  private end(error?: string) {
    if (this.ended) return;
    this.ended = true;
    this.finishTurn();
    this.release();
    this.setState('closed');
    this.on.onEnd(error);
  }

  private release() {
    clearInterval(this.ticker);
    clearTimeout(this.confirm);
    void KeepAwake.allowSleep().catch(() => {});
    document.removeEventListener('visibilitychange', this.onVisible);
    void this.wake?.release().catch(() => {});
    this.wake = undefined;
    void this.resumeApp?.remove();
    this.resumeApp = undefined;
    this.player?.clear();
    this.stream?.getTracks().forEach((t) => t.stop());
    if (this.socket && this.socket.readyState < WebSocket.CLOSING) this.socket.close(1000);
    if (this.context && this.context.state !== 'closed') void this.context.close();
  }
}

function friendly(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError') return 'Muxi needs microphone access. Allow it in your device settings, then try again.';
  if (name === 'NotFoundError') return 'No microphone was found on this device.';
  if (name === 'NotReadableError') return 'Another app is using the microphone. Close it and try again.';
  return e instanceof Error ? e.message : 'Voice could not start. Please try again.';
}
