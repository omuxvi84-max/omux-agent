import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ApprovalRepository } from '../../workers/approvals';
import { CredentialVault } from '../../workers/credentials';
import { WorkerEngine } from '../../workers/engine';
import { safeWorkspacePath } from '../../workers/files';
import { signWorkerRequest, verifyWorkerRequest } from '../../workers/protocol';
import { linuxSandboxAvailable, nodeSandboxAvailable, pythonSandboxAvailable } from '../../workers/sandbox';

const USER = '11111111-1111-4111-8111-111111111111';
const APPROVAL = '44444444-4444-4444-8444-444444444444';
const approved = { id: APPROVAL, approved: true } as const;
const repository = (): ApprovalRepository => ({
  authorize: vi.fn(async () => {}), approved: vi.fn(async () => []), complete: vi.fn(async () => {}),
});
const temp = () => mkdtemp(path.join(tmpdir(), 'omux-worker-test-'));
const isolated = linuxSandboxAvailable();
const python = isolated && pythonSandboxAvailable();
const node = isolated && nodeSandboxAvailable();
const realIt = (condition: boolean) => condition ? it : it.skip;

describe('worker protocol', () => {
  it('authenticates exact requests and rejects tampering and replay', async () => {
    const secret = 'a-test-secret-that-is-long-enough-32-characters';
    const now = 1_700_000_000_000;
    const raw = JSON.stringify({ principal: USER, tool: 'worker_files', args: { action: 'list', path: '.' } });
    const headers = await signWorkerRequest(secret, 'POST', '/executions', raw, now);
    const nonces = new Set<string>();
    expect(await verifyWorkerRequest(secret, 'POST', '/executions', raw, headers, now, nonces)).toBe(true);
    expect(await verifyWorkerRequest(secret, 'POST', '/executions', raw, headers, now, nonces)).toBe(false);
    expect(await verifyWorkerRequest(secret, 'POST', '/executions', `${raw} `, headers, now)).toBe(false);
    expect(await verifyWorkerRequest('wrong-secret-that-is-long-enough-32-characters', 'POST', '/executions', raw, headers, now)).toBe(false);
  });
});

describe('workspace and approvals', () => {
  it('keeps file paths inside the workspace and requires approval for writes', async () => {
    const root = await temp();
    const workspace = path.join(root, 'workspace');
    await mkdir(workspace);
    await writeFile(path.join(root, 'outside.txt'), 'outside');
    await expect(safeWorkspacePath(workspace, '../outside.txt')).rejects.toThrow();
    const engine = new WorkerEngine({ workspaceRoot: root, approvals: repository() });
    const write = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'write', path: 'hello.txt', content: 'hello' } });
    expect(write).toMatchObject({ status: 'awaiting_approval', approvalRequired: true });
    const written = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'write', path: 'hello.txt', content: 'hello' }, approval: approved });
    expect(written.status).toBe('completed');
    const read = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'read', path: 'hello.txt' } });
    expect(read).toMatchObject({ status: 'completed', result: { encoding: 'utf8', content: 'hello' } });
    const escape = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'read', path: '../outside.txt' } });
    expect(escape.status).toBe('failed');
    expect(escape.error).not.toContain(root);
    await symlink(path.join(root, 'outside.txt'), path.join(workspace, 'outside-link'));
    const linked = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'read', path: 'outside-link' } });
    expect(linked.status).toBe('failed');
    const invalidBase64 = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'write', path: 'bad.txt', content: 'not base64!', encoding: 'base64' }, approval: approved });
    expect(invalidBase64.status).toBe('failed');
  });

  it('denies credential-like file reads and dangerous Git options', async () => {
    const root = await temp();
    const engine = new WorkerEngine({ workspaceRoot: root, approvals: repository() });
    const workspace = await engine.workspaceFor(USER);
    await writeFile(path.join(workspace, '.env'), 'secret=value');
    await mkdir(path.join(workspace, '.git'));
    await writeFile(path.join(workspace, '.git', 'config'), 'credential=value');
    const sensitive = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'read', path: '.env' } });
    expect(sensitive).toMatchObject({ status: 'failed' });
    expect(sensitive.error).toContain('sensitive');
    const nested = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'read', path: '.git/config' } });
    expect(nested.status).toBe('failed');
    const nonCanonical = await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'write', path: 'bad-base64.txt', content: 'AB==', encoding: 'base64' }, approval: approved });
    expect(nonCanonical.status).toBe('failed');
    const git = await engine.execute({ principal: USER, tool: 'worker_git', args: { action: 'status', args: ['--upload-pack=command'] } });
    expect(git).toMatchObject({ status: 'failed' });
    expect(git.error).toContain('options');
    await engine.close();
  });

  it('does not advertise disabled code execution as ready', async () => {
    const engine = new WorkerEngine({ workspaceRoot: await temp(), allowCode: false });
    const health = await engine.health() as { sandbox: { python: boolean; node: boolean } };
    expect(health.sandbox.python).toBe(false);
    expect(health.sandbox.node).toBe(false);
    await engine.close();
  });

  it('does not execute a disabled shell even with an approval', async () => {
    const engine = new WorkerEngine({ workspaceRoot: await temp(), approvals: repository(), allowShell: false });
    const result = await engine.execute({ principal: USER, tool: 'worker_shell', args: { command: 'echo no' }, approval: approved });
    expect(result).toMatchObject({ status: 'failed', ok: false });
    expect(result.error).toContain('disabled');
  });

  it('joins duplicate execution ids and rejects a different payload', async () => {
    const engine = new WorkerEngine({ workspaceRoot: await temp(), approvals: repository() });
    const id = '66666666-6666-4666-8666-666666666666';
    const request = { principal: USER, tool: 'worker_files', args: { action: 'write', path: 'once.txt', content: 'once' }, approval: approved } as const;
    const first = await engine.execute(request, id);
    const second = await engine.execute(request, id);
    expect(second).toEqual(first);
    const different = await engine.execute({ ...request, args: { ...request.args, content: 'changed' } }, id);
    expect(different).toMatchObject({ status: 'failed', ok: false });
    await engine.close();
  });

  it('cancels queued work while approval authorization is pending', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const approvals = { ...repository(), authorize: vi.fn(() => gate) };
    const engine = new WorkerEngine({ workspaceRoot: await temp(), approvals });
    const id = '77777777-7777-4777-8777-777777777777';
    const pending = engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'write', path: 'cancelled.txt', content: 'no' }, approval: approved }, id);
    await vi.waitFor(() => expect(approvals.authorize).toHaveBeenCalled());
    expect(engine.requestCancellation(id, USER)).toBe(true);
    release();
    expect(await pending).toMatchObject({ status: 'cancelled', ok: false });
    await expect(readFile(path.join(await engine.workspaceFor(USER), 'cancelled.txt'), 'utf8')).rejects.toThrow();
    await engine.close();
  });

  realIt(python)('runs real Python in the isolated workspace', async () => {
    const root = await temp();
    const engine = new WorkerEngine({ workspaceRoot: root, approvals: repository() });
    const result = await engine.execute({ principal: USER, tool: 'worker_python', args: { code: 'from pathlib import Path; Path("/workspace/value.txt").write_text("python"); print(6 * 7)' }, approval: approved });
    expect(result).toMatchObject({ status: 'completed', result: { exitCode: 0, stdout: '42\n' } });
    expect(await readFile(path.join(await engine.workspaceFor(USER), 'value.txt'), 'utf8')).toBe('python');
    await engine.close();
  });

  realIt(node)('runs real Node.js in the isolated workspace', async () => {
    const root = await temp();
    const engine = new WorkerEngine({ workspaceRoot: root, approvals: repository() });
    const result = await engine.execute({ principal: USER, tool: 'worker_node', args: { code: 'require("fs").writeFileSync("/workspace/value.txt", "node"); console.log(6 * 7)' }, approval: approved });
    expect(result).toMatchObject({ status: 'completed', result: { exitCode: 0, stdout: '42\n' } });
    expect(await readFile(path.join(await engine.workspaceFor(USER), 'value.txt'), 'utf8')).toBe('node');
    await engine.close();
  });

  realIt(python)('cancels a running process', async () => {
    const engine = new WorkerEngine({ workspaceRoot: await temp(), approvals: repository() });
    const id = '55555555-5555-4555-8555-555555555555';
    const pending = engine.execute({ principal: USER, tool: 'worker_python', args: { code: 'import time; time.sleep(30)' }, approval: approved }, id);
    await vi.waitFor(() => expect(engine.get(id, USER)?.status).toBe('running'));
    expect(engine.cancel(id, USER)).toBe(true);
    expect((await pending).status).toBe('cancelled');
    await engine.close();
  });

  it('verifies sequential read-only orchestration and rejects implicit sensitive steps', async () => {
    const engine = new WorkerEngine({ workspaceRoot: await temp(), approvals: repository() });
    await engine.execute({ principal: USER, tool: 'worker_files', args: { action: 'write', path: 'hello.txt', content: 'hello' }, approval: approved });
    const result = await engine.execute({ principal: USER, tool: 'worker_orchestrate', args: { mode: 'sequential', steps: [
      { tool: 'worker_files', args: { action: 'read', path: 'hello.txt' } },
      { tool: 'worker_files', args: { action: 'list', path: '.' } },
    ] }, approval: approved });
    expect(result.status).toBe('completed');
    expect((result.result as { results: unknown[] }).results).toHaveLength(2);
    const sensitive = await engine.execute({ principal: USER, tool: 'worker_orchestrate', args: { steps: [{ tool: 'worker_files', args: { action: 'delete', path: 'hello.txt' } }] }, approval: approved });
    expect(sensitive.status).toBe('failed');
    expect(sensitive.error).toContain('individual approval');
    await engine.close();
  });
});

describe('credential vault', () => {
  it('encrypts credentials at rest and returns them only to the browser adapter', async () => {
    const root = await temp();
    const file = path.join(root, 'credentials.json');
    const vault = new CredentialVault(file, Buffer.alloc(32, 7));
    await vault.set('mail', 'do-not-store-this-plaintext');
    expect(await vault.get('mail')).toBe('do-not-store-this-plaintext');
    expect(await vault.list()).toEqual(['mail']);
    expect(await readFile(file, 'utf8')).not.toContain('do-not-store-this-plaintext');
    expect(await vault.remove('mail')).toBe(true);
    expect(await vault.get('mail')).toBeNull();
  });
});
