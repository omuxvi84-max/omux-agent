import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { assertPublicUrl } from './browser';
import { safeWorkspacePath } from './files';
import { runIsolated, type ProcessResult } from './sandbox';
import { redactSecrets, safeError } from './protocol';

const READ_ACTIONS = new Set(['status', 'log', 'diff', 'rev-parse']);
const ACTIONS = new Set([...READ_ACTIONS, 'init', 'add', 'commit', 'checkout', 'branch', 'clone', 'pull', 'push']);
const NETWORK_ACTIONS = new Set(['clone', 'pull', 'push']);

function checked(result: ProcessResult): ProcessResult {
  if (result.timedOut) throw new Error('Git command timed out');
  if (result.cancelled) throw new Error('Git command was cancelled');
  if (result.outputTooLarge) throw new Error('Git output was too large');
  if (result.exitCode !== 0) throw new Error(safeError(result.stderr || `Git exited ${result.exitCode}`));
  return { ...result, stdout: redactSecrets(result.stdout), stderr: redactSecrets(result.stderr) };
}

async function repositoryUrl(raw: unknown): Promise<URL> {
  const url = await assertPublicUrl(raw);
  if (url.protocol !== 'https:') throw new Error('Git repositories must use public HTTPS URLs');
  const allowed = (process.env.MUXI_GIT_ALLOWED_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length) throw new Error('Git network operations require MUXI_GIT_ALLOWED_HOSTS');
  if (!allowed.includes(url.hostname.toLowerCase())) throw new Error('Git repository host is not allowed');
  return url;
}

async function checkRemotes(workspace: string, cwd: string, signal?: AbortSignal): Promise<void> {
  const options = { workspace, cwd, signal, timeoutMs: 10_000 };
  const remotes = checked(await runIsolated(['/usr/bin/git', 'remote'], options));
  for (const name of remotes.stdout.split('\n').map((line) => line.trim()).filter(Boolean)) {
    if (!/^[a-zA-Z0-9._-]{1,80}$/.test(name)) throw new Error('Invalid Git remote name');
    const urls = checked(await runIsolated(['/usr/bin/git', 'remote', 'get-url', '--all', name], options));
    for (const raw of urls.stdout.split('\n').map((line) => line.trim()).filter(Boolean)) await repositoryUrl(raw);
  }
}

export async function gitOperation(workspace: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const action = String(args.action);
  if (!ACTIONS.has(action)) throw new Error('Unsupported Git action');
  const relative = typeof args.path === 'string' && args.path ? args.path : '.';
  const repository = await safeWorkspacePath(workspace, relative);
  const cwd = path.relative(workspace, repository) || '.';
  if (args.args !== undefined && (!Array.isArray(args.args) || args.args.some((value) => typeof value !== 'string'))) {
    throw new Error('Git args must be an array of strings');
  }
  const extra = Array.isArray(args.args) ? args.args.slice(0, 30) as string[] : [];
  // Deliberately allow positional path/revision arguments, but no options.
  // Options such as --upload-pack, --exec, --git-dir and -c can escape the
  // intended operation or execute a command. Advanced options are a separate
  // explicitly reviewed feature, not an implicit part of this tool.
  if (extra.some((value) => value.includes('\0') || (value.startsWith('-') && value !== '--'))) {
    throw new Error('Git options are not permitted; use the basic action arguments');
  }
  if (NETWORK_ACTIONS.has(action) && process.env.MUXI_WORKER_NETWORK !== 'true') {
    throw new Error('Git network operations are disabled on this worker');
  }
  if (action === 'clone') {
    if (extra.length) throw new Error('Clone accepts only a URL and workspace path');
    if (typeof args.url !== 'string') throw new Error('A repository URL is required');
    const url = await repositoryUrl(args.url);
    await mkdir(repository, { recursive: true, mode: 0o700 });
    return checked(await runIsolated(['/usr/bin/git', 'clone', '--', url.toString(), '.'], { workspace, cwd, signal, timeoutMs: 30_000, network: true }));
  }
  if (action === 'pull' || action === 'push') await checkRemotes(workspace, cwd, signal);
  const command = action === 'rev-parse' ? ['rev-parse', ...extra] : [action, ...extra];
  return checked(await runIsolated(['/usr/bin/git', ...command], { workspace, cwd, signal, timeoutMs: 30_000, network: NETWORK_ACTIONS.has(action) }));
}
