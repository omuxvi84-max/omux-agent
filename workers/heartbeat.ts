import { signWorkerRequest } from './protocol';

export type HeartbeatOptions = {
  secret: string;
  workerId: string;
  endpoint: () => string;
  principals: () => Iterable<string>;
  capabilities: () => Promise<string[]>;
  intervalMs?: number;
  fetch?: typeof fetch;
};

/**
 * Keeps the existing signed registration endpoint live. The worker calls its
 * own loopback HTTP endpoint so authentication and replay checks are exercised
 * exactly as they are for gateway requests; no second registry is introduced.
 */
export class WorkerHeartbeat {
  private timer?: ReturnType<typeof setInterval>;
  private stopped = true;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly fetch: typeof fetch;

  constructor(private readonly options: HeartbeatOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, this.options.intervalMs ?? 60_000);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async refresh(): Promise<void> {
    if (this.stopped) return;
    await Promise.all([...this.options.principals()].map((principal) => this.register(principal)));
  }

  async register(principal: string): Promise<void> {
    if (this.stopped || this.inFlight.has(principal)) return this.inFlight.get(principal);
    const run = (async () => {
      try {
        const capabilities = await this.options.capabilities();
        if (this.stopped) return;
        const path = '/register?heartbeat=1';
        const raw = JSON.stringify({ principal, workerId: this.options.workerId, capabilities });
        const headers = await signWorkerRequest(this.options.secret, 'POST', path, raw);
        const response = await this.fetch(`${this.options.endpoint()}${path}`, {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: raw,
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`Worker heartbeat returned ${response.status}`);
      } catch {
        // Discovery remains best-effort. The next interval retries, and an
        // unavailable registry must not stop execution or leak configuration.
      }
    })().finally(() => { this.inFlight.delete(principal); });
    this.inFlight.set(principal, run);
    return run;
  }
}
