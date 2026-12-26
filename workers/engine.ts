import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { AndroidWorker } from './android';
import { BrowserWorker } from './browser';
import { CredentialVault } from './credentials';
import { fileOperation } from './files';
import { gitOperation } from './git';
import { McpWorker, type McpServerConfig } from './mcp';
import { isReadOnly, isWorkerTool, requiresApproval, validateToolArgs, WORKER_TOOL_BY_NAME, type WorkerToolName } from './policy';
import { redactSecrets, safeError, stableStringify, type WorkerExecutionRequest, type WorkerExecutionResult } from './protocol';
import { gitSandboxAvailable, isolationAvailable, nodeSandboxAvailable, pythonSandboxAvailable, runIsolated, type ProcessResult } from './sandbox';
import type { ApprovalRepository } from './approvals';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Job = {
  result: WorkerExecutionResult;
  controller: AbortController;
  request: { principal: string; tool: string; argsHash: string };
  done: Promise<WorkerExecutionResult>;
};
type EngineOptions = {
  workspaceRoot: string;
  allowShell?: boolean;
  allowCode?: boolean;
  allowBrowser?: boolean;
  allowAndroid?: boolean;
  browser?: BrowserWorker;
  android?: AndroidWorker;
  mcp?: McpWorker;
  mcpConfigs?: McpServerConfig[];
  browserExecutable?: string;
  adbPath?: string;
  androidSerial?: string;
  credentials?: CredentialVault | null;
  approvals?: ApprovalRepository;
  /** Must match the approval repository's configured worker identity. */
  workerId?: string;
};

function processOutput(result: ProcessResult): unknown {
  if (result.timedOut) throw new Error('Execution timed out');
  if (result.cancelled) throw new Error('Execution was cancelled');
  if (result.outputTooLarge) throw new Error('Execution output exceeded the limit');
  if (result.exitCode !== 0) throw new Error(safeError(result.stderr || `Process exited ${result.exitCode}`));
  return { exitCode: result.exitCode, stdout: redactSecrets(result.stdout), stderr: redactSecrets(result.stderr), untrusted: true };
}

export class WorkerEngine {
  private readonly jobs = new Map<string, Job>();
  private readonly pendingCancellations = new Map<string, string>();
  private readonly browser: BrowserWorker;
  private readonly android: AndroidWorker;
  private readonly mcp: McpWorker;
  private readonly processingApprovals = new Set<string>();
  private readonly workerId: string;
  private healthCache: { at: number; value: unknown } | null = null;

  constructor(private readonly options: EngineOptions) {
    this.workerId = options.workerId ?? randomUUID();
    this.browser = options.browser ?? new BrowserWorker({ executablePath: options.browserExecutable, vault: options.credentials });
    this.android = options.android ?? new AndroidWorker({ adbPath: options.adbPath, serial: options.androidSerial });
    this.mcp = options.mcp ?? new McpWorker(options.mcpConfigs ?? []);
  }

  get id(): string { return this.workerId; }

  async workspaceFor(principal: string): Promise<string> {
    if (!UUID.test(principal)) throw new Error('Invalid worker principal');
    const hash = createHash('sha256').update(principal).digest('hex').slice(0, 32);
    const directory = path.join(this.options.workspaceRoot, hash);
    const workspace = path.join(directory, 'workspace');
    await mkdir(this.options.workspaceRoot, { recursive: true, mode: 0o700 });
    await chmod(this.options.workspaceRoot, 0o700);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    await chmod(workspace, 0o700);
    return workspace;
  }

  private base(id: string, request: WorkerExecutionRequest): WorkerExecutionResult {
    return {
      id, principal: String(request.principal ?? ''), tool: String(request.tool ?? ''), status: 'queued', ok: false,
      startedAt: new Date().toISOString(),
    };
  }

  async execute(request: WorkerExecutionRequest, id: string = randomUUID(), parentSignal?: AbortSignal): Promise<WorkerExecutionResult> {
    const result = this.base(id, request);
    const tool = String(request.tool ?? '');
    const finish = (status: WorkerExecutionResult['status'], error?: unknown, value?: unknown, approvalRequired = false): WorkerExecutionResult => ({
      ...result, tool, status, ok: status === 'completed', ...(error ? { error: safeError(error) } : {}),
      ...(value !== undefined ? { result: value } : {}), ...(approvalRequired ? { approvalRequired: true } : {}),
      finishedAt: new Date().toISOString(),
    });
    if (parentSignal?.aborted) return finish('cancelled', 'Execution was cancelled');
    const cancellationRequested = () => {
      if (parentSignal?.aborted) return true;
      if (this.pendingCancellations.get(id) !== request.principal) return false;
      this.pendingCancellations.delete(id);
      return true;
    };
    const existing = this.jobs.get(id);
    if (existing) {
      const sameRequest = existing.request.principal === request.principal && existing.request.tool === tool
        && existing.request.argsHash === stableStringify(request.args ?? {});
      return sameRequest ? existing.done : finish('failed', 'Execution id already exists with different arguments');
    }
    if (cancellationRequested()) return finish('cancelled', 'Execution was cancelled');
    if (request.args !== undefined && (!request.args || typeof request.args !== 'object' || Array.isArray(request.args))) return finish('failed', 'Arguments must be an object');
    const args = request.args === undefined ? {} : JSON.parse(stableStringify(request.args)) as Record<string, unknown>;
    if (!UUID.test(request.principal)) return finish('failed', 'Invalid worker principal');
    if (!isWorkerTool(tool) && !tool.startsWith('mcp_')) return finish('failed', `Unknown tool ${tool}`);
    if (isWorkerTool(tool)) {
      const bad = validateToolArgs(WORKER_TOOL_BY_NAME.get(tool)!, args);
      if (bad) return finish('failed', bad);
    }
    if (tool === 'worker_shell' && this.options.allowShell !== true) return finish('failed', 'Shell execution is disabled on this worker');
    if ((tool === 'worker_python' || tool === 'worker_node') && this.options.allowCode === false) return finish('failed', 'Code execution is disabled on this worker');
    if (tool === 'worker_python' && !pythonSandboxAvailable()) return finish('failed', 'Python isolation is unavailable on this worker');
    if (tool === 'worker_node' && !nodeSandboxAvailable()) return finish('failed', 'Node isolation is unavailable on this worker');
    if (tool === 'browser_automation' && this.options.allowBrowser !== true) return finish('failed', 'Browser execution is disabled on this worker');
    if (tool === 'android_execute' && this.options.allowAndroid !== true) return finish('failed', 'Android execution is disabled on this worker');
    if ((tool === 'mcp_call' || tool.startsWith('mcp_')) && !this.options.mcpConfigs?.length && !this.options.mcp) return finish('failed', 'No MCP servers are configured');
    if (requiresApproval(tool as WorkerToolName, args) && !request.approval) {
      return finish('awaiting_approval', 'Approval required before this operation can run', undefined, true);
    }
    if (requiresApproval(tool as WorkerToolName, args)) {
      if (!this.options.approvals || !request.approval) return finish('failed', 'Approval storage is not configured');
      try {
        await this.options.approvals.authorize({ id: request.approval.id, principal: request.principal, tool: tool as WorkerToolName, args, workerId: request.approval.workerId });
      } catch (error) { return finish('failed', error); }
    }

    if (cancellationRequested()) return finish('cancelled', 'Execution was cancelled');
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(parentSignal?.reason);
    parentSignal?.addEventListener('abort', forwardAbort, { once: true });
    if (parentSignal?.aborted) forwardAbort();
    let resolveDone!: (value: WorkerExecutionResult) => void;
    const done = new Promise<WorkerExecutionResult>((resolve) => { resolveDone = resolve; });
    const job: Job = { result: { ...result, tool, status: 'running' }, controller, request: { principal: request.principal, tool, argsHash: stableStringify(args) }, done };
    this.jobs.set(id, job);
    try {
      const workspace = await this.workspaceFor(request.principal);
      if (controller.signal.aborted || cancellationRequested()) throw new Error('Execution was cancelled');
      const value = await this.dispatch(tool, args, request.principal, workspace, controller.signal);
      const completed = finish('completed', undefined, value);
      job.result = completed;
      resolveDone(completed);
      return completed;
    } catch (error) {
      const failed = finish(controller.signal.aborted ? 'cancelled' : 'failed', controller.signal.aborted ? 'Execution was cancelled' : error);
      job.result = failed;
      resolveDone(failed);
      return failed;
    } finally {
      parentSignal?.removeEventListener('abort', forwardAbort);
      this.pendingCancellations.delete(id);
    }
  }

  private async dispatch(tool: string, args: Record<string, unknown>, principal: string, workspace: string, signal: AbortSignal): Promise<unknown> {
    const definition = isWorkerTool(tool) ? WORKER_TOOL_BY_NAME.get(tool) : undefined;
    const timeoutMs = definition?.timeoutMs ?? 30_000;
    if (tool === 'worker_shell') {
      if (typeof args.command !== 'string') throw new Error('A command is required');
      return processOutput(await runIsolated(['/bin/busybox', 'sh', '-c', args.command], { workspace, cwd: typeof args.cwd === 'string' ? args.cwd : '.', signal, timeoutMs }));
    }
    if (tool === 'worker_python') {
      if (typeof args.code !== 'string') throw new Error('Python code is required');
      return processOutput(await runIsolated(['/usr/bin/python3', '-I', '-c', args.code], { workspace, cwd: typeof args.cwd === 'string' ? args.cwd : '.', signal, timeoutMs }));
    }
    if (tool === 'worker_node') {
      if (typeof args.code !== 'string') throw new Error('Node code is required');
      return processOutput(await runIsolated(['/usr/local/bin/node', '-e', args.code], { workspace, cwd: typeof args.cwd === 'string' ? args.cwd : '.', signal, timeoutMs }));
    }
    if (tool === 'worker_files') return fileOperation(workspace, args);
    if (tool === 'worker_git') return gitOperation(workspace, args, signal);
    if (tool === 'worker_process') {
      if (args.action === 'list') return this.list(principal);
      if (args.action === 'kill') {
        if (typeof args.id !== 'string' || !this.cancel(args.id, principal)) throw new Error('Execution was not found');
        return { cancelled: true, id: args.id };
      }
    }
    if (tool === 'worker_orchestrate') return this.orchestrate(args, principal, signal);
    if (tool === 'browser_automation') {
      const status = await this.browser.status();
      if (!status.ready) throw new Error(status.reason ?? 'Browser is not ready');
      return this.browser.execute(principal, args, workspace, signal);
    }
    if (tool === 'android_execute') {
      const status = await this.android.status();
      if (!status.ready) throw new Error(status.reason ?? 'Android is not ready');
      return this.android.execute(principal, args, workspace, signal);
    }
    if (tool === 'mcp_call') {
      if (typeof args.server !== 'string' || typeof args.tool !== 'string' || !args.arguments || typeof args.arguments !== 'object') throw new Error('MCP server, tool and arguments are required');
      return this.mcp.call(args.server, args.tool, args.arguments as Record<string, unknown>, signal);
    }
    if (tool.startsWith('mcp_')) {
      const discovered = (await this.mcp.catalog()).find((entry) => entry.qualifiedName === tool);
      if (!discovered) throw new Error('MCP tool is not registered or is not permitted');
      return this.mcp.call(discovered.server, discovered.name, args, signal);
    }
    throw new Error('Unsupported worker tool');
  }

  private async orchestrate(args: Record<string, unknown>, principal: string, signal?: AbortSignal): Promise<unknown> {
    if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > 12) throw new Error('Orchestration needs 1 to 12 steps');
    const steps = args.steps as Array<{ tool?: unknown; args?: unknown; onFailure?: unknown; expect?: unknown }>;
    for (const step of steps) {
      if (!step || typeof step !== 'object' || typeof step.tool !== 'string' || !isWorkerTool(step.tool) || step.tool === 'worker_orchestrate') throw new Error('Invalid orchestration step');
      if (!step.args || typeof step.args !== 'object' || Array.isArray(step.args)) throw new Error('Invalid orchestration arguments');
      // Each sensitive step needs its own owner approval. Do not let a single
      // orchestration approval implicitly authorize a chain of mutations.
      if (requiresApproval(step.tool, step.args as Record<string, unknown>)) throw new Error('Sensitive orchestration steps require individual approval');
      const bad = validateToolArgs(WORKER_TOOL_BY_NAME.get(step.tool)!, step.args as Record<string, unknown>);
      if (bad) throw new Error(bad);
    }
    const control = new AbortController();
    const forwardAbort = () => control.abort(signal?.reason);
    signal?.addEventListener('abort', forwardAbort, { once: true });
    if (signal?.aborted) forwardAbort();
    const timer = setTimeout(() => control.abort(new Error('Orchestration timed out')), 90_000);
    timer.unref();
    const abortError = () => control.signal.reason instanceof Error ? control.signal.reason : new Error('Execution was cancelled');
    const runOne = async (step: (typeof steps)[number], index: number): Promise<unknown> => {
      if (control.signal.aborted) throw abortError();
      const expected = step.expect && typeof step.expect === 'object' ? step.expect as { exitCode?: number; contains?: string } : {};
      const execute = () => this.execute({ principal, tool: step.tool as string, args: step.args as Record<string, unknown> }, randomUUID(), control.signal);
      let outcome = await execute();
      if (control.signal.aborted) throw abortError();
      if (outcome.status === 'failed' && step.onFailure === 'retry') {
        outcome = await execute();
        if (control.signal.aborted) throw abortError();
      }
      const serialized = stableStringify(outcome.result);
      if (expected.exitCode !== undefined && (outcome.result as { exitCode?: number })?.exitCode !== expected.exitCode) throw new Error(`Step ${index + 1} failed verification`);
      if (expected.contains && !serialized.includes(expected.contains)) throw new Error(`Step ${index + 1} failed verification`);
      if (outcome.status !== 'completed') {
        if (step.onFailure === 'continue') return { step: index + 1, ...outcome };
        throw new Error(`Step ${index + 1} failed: ${outcome.error ?? 'unknown error'}`);
      }
      return { step: index + 1, ...outcome };
    };
    try {
      if (args.mode === 'parallel') {
        // All steps were checked read-only above; bound parallelism to three.
        const output = [];
        for (let i = 0; i < steps.length; i += 3) output.push(...await Promise.all(steps.slice(i, i + 3).map((step, j) => runOne(step, i + j))));
        return { mode: 'parallel', results: output };
      }
      const output = [];
      for (let i = 0; i < steps.length; i++) output.push(await runOne(steps[i], i));
      return { mode: 'sequential', results: output };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forwardAbort);
    }
  }

  get(id: string, principal: string): WorkerExecutionResult | null {
    const job = this.jobs.get(id);
    if (!job || job.result.principal !== principal) return null;
    return { ...job.result };
  }

  list(principal: string): Array<Omit<WorkerExecutionResult, 'result'>> {
    return [...this.jobs.values()].map((job) => job.result).filter((result) => result.principal === principal)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 50)
      .map(({ result: _result, ...meta }) => meta);
  }

  cancel(id: string, principal?: string): boolean {
    const job = this.jobs.get(id);
    if (!job || (principal && job.result.principal !== principal) || !['queued', 'running'].includes(job.result.status)) return false;
    this.pendingCancellations.delete(id);
    job.controller.abort();
    job.result = { ...job.result, status: 'cancelled', ok: false, error: 'Execution was cancelled', finishedAt: new Date().toISOString() };
    return true;
  }

  /** Record cancellation while an execution is still queued or authorizing. */
  requestCancellation(id: string, principal: string): boolean {
    const job = this.jobs.get(id);
    if (job) return this.cancel(id, principal);
    this.pendingCancellations.set(id, principal);
    return true;
  }

  async health(): Promise<unknown> {
    if (this.healthCache && Date.now() - this.healthCache.at < 5_000) return this.healthCache.value;
    const [browserStatus, androidStatus, mcp] = await Promise.all([
      this.options.allowBrowser === true ? this.browser.status() : Promise.resolve({ configured: false, ready: false, reason: 'Browser execution is disabled.' }),
      this.options.allowAndroid === true ? this.android.status() : Promise.resolve({ configured: false, ready: false, reason: 'Android execution is disabled.' }),
      (this.options.mcpConfigs?.length ? this.mcp.status() : Promise.resolve([])),
    ]);
    const browser = { ...browserStatus, enabled: this.options.allowBrowser === true };
    const android = { ...androidStatus, enabled: this.options.allowAndroid === true };
    const isolated = await isolationAvailable();
    const value = {
      ok: true, service: 'omux-execution-worker', version: '1',
      sandbox: {
        linux: isolated,
        python: this.options.allowCode !== false && isolated && pythonSandboxAvailable(),
        node: this.options.allowCode !== false && isolated && nodeSandboxAvailable(),
        git: isolated && gitSandboxAvailable(), shell: isolated && this.options.allowShell === true,
      },
      browser, android, mcp,
    };
    this.healthCache = { at: Date.now(), value };
    return value;
  }

  /** Claim and execute owner-approved rows without cross-worker duplication. */
  async processApproved(): Promise<number> {
    const repository = this.options.approvals;
    // Polling an unleased approved row would allow two workers to execute the
    // same operation. Repositories must implement the atomic claim operation.
    if (!repository?.claim) return 0;
    let rows;
    try { rows = await repository.claim(this.workerId); } catch { return 0; }
    if (!Array.isArray(rows)) return 0;
    let processed = 0;
    for (const row of rows) {
      if (this.processingApprovals.has(row.id)) continue;
      this.processingApprovals.add(row.id);
      const renew = repository.renew?.bind(repository);
      let renewal: ReturnType<typeof setInterval> | undefined;
      let leaseLost = false;
      const loseLease = () => {
        leaseLost = true;
        this.requestCancellation(row.id, row.user_id);
      };
      if (renew) {
        renewal = setInterval(() => {
          void renew(row.id, this.workerId).then((live) => { if (!live) loseLease(); }).catch(loseLease);
        }, 30_000);
        renewal.unref();
      }
      try {
        if (!row.input.args || typeof row.input.args !== 'object' || Array.isArray(row.input.args)) throw new Error('Approval has invalid arguments');
        const result = await this.execute({
          principal: row.user_id, tool: row.tool_id, args: row.input.args,
          approval: { id: row.id, approved: true, workerId: this.workerId },
        }, row.id);
        if (leaseLost || (renew && !await renew(row.id, this.workerId))) throw new Error('Approval lease was lost before completion');
        await repository.complete(row.id, result, this.workerId);
        processed++;
      } catch (error) {
        await repository.complete(row.id, { ok: false, error: safeError(error), tool: row.tool_id, principal: row.user_id, status: 'failed' }, this.workerId).catch(() => {});
      } finally {
        if (renewal) clearInterval(renewal);
        this.processingApprovals.delete(row.id);
      }
    }
    return processed;
  }

  async close(): Promise<void> {
    for (const id of this.jobs.keys()) this.cancel(id);
    await Promise.all([this.browser.closeAll(), this.mcp.close()]);
  }
}
