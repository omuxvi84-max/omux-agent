/** Stable, restart-safe identity shared by registration and approval leases. */
export function configuredWorkerId(raw: string | undefined): string {
  const id = (raw ?? '').trim();
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
    throw new Error('MUXI_WORKER_ID must contain only letters, numbers, underscores or hyphens (maximum 80 characters)');
  }
  return id;
}

export type WorkerRegistration = {
  id: string;
  principal: string;
  capabilities: string[];
  registeredAt: string;
  lastSeen: string;
  status: 'active' | 'stale';
};

export interface WorkerRegistry {
  register(row: { id: string; principal: string; capabilities: string[] }): Promise<void>;
  list(principal: string): Promise<WorkerRegistration[]>;
}

const activeFor = 5 * 60_000;
const present = (row: { id: string; principal: string; capabilities: string[]; registeredAt: string; lastSeen: string }): WorkerRegistration => ({
  ...row,
  status: Date.now() - Date.parse(row.lastSeen) <= activeFor ? 'active' : 'stale',
});

/** Local fallback; production configures the shared Supabase implementation. */
export class MemoryWorkerRegistry implements WorkerRegistry {
  private readonly rows = new Map<string, Omit<WorkerRegistration, 'status'>>();
  async register(row: { id: string; principal: string; capabilities: string[] }): Promise<void> {
    const previous = this.rows.get(`${row.principal}:${row.id}`);
    const now = new Date().toISOString();
    this.rows.set(`${row.principal}:${row.id}`, {
      id: row.id, principal: row.principal, capabilities: row.capabilities,
      registeredAt: previous?.registeredAt ?? now, lastSeen: now,
    });
  }
  async list(principal: string): Promise<WorkerRegistration[]> {
    return [...this.rows.values()].filter((row) => row.principal === principal).map(present);
  }
}

/** Service-role access stays in the worker; no user token or table policy is needed. */
export class SupabaseWorkerRegistry implements WorkerRegistry {
  constructor(private readonly options: { url: string; serviceKey: string; fetch?: typeof fetch }) {}
  private get fetch(): typeof fetch { return this.options.fetch ?? globalThis.fetch; }
  private headers(): Record<string, string> {
    return { apikey: this.options.serviceKey, Authorization: `Bearer ${this.options.serviceKey}`, 'Content-Type': 'application/json' };
  }
  async register(row: { id: string; principal: string; capabilities: string[] }): Promise<void> {
    const response = await this.fetch(`${this.options.url}/rest/v1/rpc/register_worker`, {
      method: 'POST', headers: this.headers(),
      body: JSON.stringify({ p_principal: row.principal, p_worker_id: row.id, p_capabilities: row.capabilities }),
    });
    if (!response.ok) throw new Error(`Worker registration returned ${response.status}`);
  }
  async list(principal: string): Promise<WorkerRegistration[]> {
    const response = await this.fetch(`${this.options.url}/rest/v1/worker_registrations?select=worker_id,capabilities,registered_at,last_seen&principal=eq.${encodeURIComponent(principal)}&order=registered_at.asc`, { headers: this.headers() });
    if (!response.ok) throw new Error(`Worker discovery returned ${response.status}`);
    const rows = await response.json();
    if (!Array.isArray(rows)) return [];
    return rows.filter((row) => typeof row?.worker_id === 'string').map((row) => present({
      id: row.worker_id, principal, capabilities: Array.isArray(row.capabilities) ? row.capabilities.filter((value: unknown): value is string => typeof value === 'string').slice(0, 100) : [],
      registeredAt: String(row.registered_at ?? row.last_seen ?? new Date().toISOString()),
      lastSeen: String(row.last_seen ?? row.registered_at ?? new Date().toISOString()),
    }));
  }
}
