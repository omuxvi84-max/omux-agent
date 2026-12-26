import { isWorkerTool, requiresApproval, type WorkerToolName } from './policy';
import { stableStringify } from './protocol';

export type ApprovedRequest = {
  id: string;
  user_id: string;
  tool_id: string;
  input: { runtime?: string; args?: Record<string, unknown> };
  worker_claimed_by?: string | null;
  worker_lease_until?: string | null;
  expires_at?: string | null;
};

export interface ApprovalRepository {
  authorize(request: { id: string; principal: string; tool: WorkerToolName; args: Record<string, unknown>; workerId?: string }): Promise<void>;
  approved(): Promise<ApprovedRequest[]>;
  /** Atomically claim work. Implementations without a lease are not polled. */
  claim?(workerId: string): Promise<ApprovedRequest[]>;
  /** Extend a live lease; false means this worker no longer owns it. */
  renew?(id: string, workerId: string): Promise<boolean>;
  complete(id: string, result: { ok: boolean; error?: string; result?: unknown; tool?: string; principal?: string; status?: string }, workerId?: string): Promise<void>;
}

const live = (value: unknown): boolean => typeof value === 'string' && Number.isFinite(Date.parse(value)) && Date.parse(value) > Date.now();

/** Service-role access stays in the worker; user tokens are never needed here. */
export class SupabaseApprovalRepository implements ApprovalRepository {
  private readonly workerId: string;
  constructor(private readonly options: { url: string; serviceKey: string; fetch?: typeof fetch; workerId?: string }) {
    this.workerId = options.workerId ?? crypto.randomUUID();
  }

  private get fetch(): typeof fetch { return this.options.fetch ?? globalThis.fetch; }
  private headers(): Record<string, string> {
    return { apikey: this.options.serviceKey, Authorization: `Bearer ${this.options.serviceKey}`, 'Content-Type': 'application/json' };
  }

  async authorize({ id, principal, tool, args, workerId }: { id: string; principal: string; tool: WorkerToolName; args: Record<string, unknown>; workerId?: string }): Promise<void> {
    if (!requiresApproval(tool, args)) return;
    const owner = workerId ?? this.workerId;
    const query = `approvals?id=eq.${encodeURIComponent(id)}&user_id=eq.${encodeURIComponent(principal)}&tool_id=eq.${encodeURIComponent(tool)}&status=eq.approved&worker_claimed_by=eq.${encodeURIComponent(owner)}&select=*&limit=1`;
    const response = await this.fetch(`${this.options.url}/rest/v1/${query}`, { headers: this.headers() });
    if (!response.ok) throw new Error(`Approval lookup returned ${response.status}`);
    const rows = await response.json() as ApprovedRequest[];
    const row = rows[0];
    if (!row || row.input?.runtime !== 'worker' || row.worker_claimed_by !== owner
      || !live(row.worker_lease_until) || !live(row.expires_at)
      || stableStringify(row.input.args ?? {}) !== stableStringify(args)) {
      throw new Error('Approval does not match this operation or its lease has expired');
    }
  }

  async approved(): Promise<ApprovedRequest[]> {
    const response = await this.fetch(`${this.options.url}/rest/v1/approvals?status=eq.approved&select=*&order=decided_at.asc&limit=50`, { headers: this.headers() });
    if (!response.ok) throw new Error(`Approval polling returned ${response.status}`);
    const rows = await response.json() as ApprovedRequest[];
    return rows.filter((row) => row.input?.runtime === 'worker' && isWorkerTool(row.tool_id) && row.user_id && row.id);
  }

  async claim(workerId = this.workerId): Promise<ApprovedRequest[]> {
    const response = await this.fetch(`${this.options.url}/rest/v1/rpc/claim_worker_approval`, {
      method: 'POST', headers: this.headers(), body: JSON.stringify({ worker_id: workerId }),
    });
    if (!response.ok) throw new Error(`Approval claim returned ${response.status}`);
    const rows = await response.json() as ApprovedRequest[];
    if (!Array.isArray(rows)) return [];
    return rows.filter((row) => row.input?.runtime === 'worker' && isWorkerTool(row.tool_id) && row.user_id && row.id
      && row.worker_claimed_by === workerId && live(row.worker_lease_until) && live(row.expires_at));
  }

  async renew(id: string, workerId = this.workerId): Promise<boolean> {
    const response = await this.fetch(`${this.options.url}/rest/v1/rpc/renew_worker_approval`, {
      method: 'POST', headers: this.headers(), body: JSON.stringify({ approval_id: id, worker_id: workerId }),
    });
    if (!response.ok) throw new Error(`Approval renewal returned ${response.status}`);
    return await response.json() === true;
  }

  async complete(id: string, result: { ok: boolean; error?: string; result?: unknown; tool?: string; principal?: string; status?: string }, workerId = this.workerId): Promise<void> {
    const lease = encodeURIComponent(new Date().toISOString());
    const response = await this.fetch(`${this.options.url}/rest/v1/approvals?id=eq.${encodeURIComponent(id)}&status=eq.approved&worker_claimed_by=eq.${encodeURIComponent(workerId)}&worker_lease_until=gt.${lease}`, {
      method: 'PATCH', headers: { ...this.headers(), Prefer: 'return=representation' },
      body: JSON.stringify({
        status: result.ok ? 'completed' : 'failed',
        result: result.ok ? 'Execution completed' : 'Execution failed',
        worker_lease_until: null, worker_claimed_by: null, expires_at: null, decided_at: new Date().toISOString(),
      }),
    });
    const rows = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(rows) || rows.length !== 1) throw new Error('Approval completion did not match the worker lease');
    const execution = result as { tool?: string; principal?: string; status?: string };
    const actor = execution.principal && /^[0-9a-f-]{36}$/i.test(execution.principal) ? execution.principal : null;
    try {
      const auditResponse = await this.fetch(`${this.options.url}/rest/v1/audit_logs`, {
        method: 'POST',
        headers: { ...this.headers(), Prefer: 'return=minimal' },
        body: JSON.stringify({
          actor_user_id: actor,
          action: result.ok ? 'worker.execution.completed' : 'worker.execution.failed',
          resource_type: 'execution', resource_id: id,
          details: { approval_id: id, tool: execution.tool ?? '', status: execution.status ?? (result.ok ? 'completed' : 'failed') },
        }),
      });
      if (!auditResponse.ok) console.warn('Worker audit write failed', auditResponse.status);
    } catch { /* Audit is best-effort and must not change execution outcome. */ }
  }
}
