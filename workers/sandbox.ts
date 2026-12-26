import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export type ProcessResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Raw stdout is retained for binary adb exec-out responses. */
  stdoutData: Buffer;
  timedOut: boolean;
  cancelled: boolean;
  outputTooLarge: boolean;
  signal?: string;
};

export type ProcessOptions = {
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
  input?: string;
  cwd?: string;
  /** Opt in to network namespace access for this process only. */
  network?: boolean;
};

const MAX_OUTPUT = 256 * 1024;
const cleanEnv = {
  PATH: '/usr/local/bin:/usr/bin:/bin',
  HOME: '/workspace',
  TMPDIR: '/tmp',
  LANG: 'C.UTF-8',
  PYTHONNOUSERSITE: '1',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  NODE_ENV: 'production',
};

/** Linux user + mount + network namespaces provide a real scratch-root sandbox. */
export function linuxSandboxAvailable(): boolean {
  return process.platform === 'linux' && existsSync('/usr/bin/unshare') && existsSync('/bin/busybox');
}

export function pythonSandboxAvailable(): boolean {
  return linuxSandboxAvailable() && existsSync('/usr/bin/python3');
}

export function nodeSandboxAvailable(): boolean {
  return linuxSandboxAvailable() && existsSync('/usr/local/bin/node');
}

export function gitSandboxAvailable(): boolean {
  return linuxSandboxAvailable() && existsSync('/usr/bin/git');
}

let isolationProbe: { at: number; value: boolean } | null = null;
let isolationProbeInFlight: Promise<boolean> | null = null;

/** Verify the namespace/chroot path itself, not just the presence of binaries. */
export async function isolationAvailable(): Promise<boolean> {
  if (!linuxSandboxAvailable()) return false;
  if (isolationProbe && Date.now() - isolationProbe.at < 30_000) return isolationProbe.value;
  if (isolationProbeInFlight) return isolationProbeInFlight;
  isolationProbeInFlight = (async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'omux-sandbox-probe-'));
    try {
      const result = await runIsolated(['/bin/busybox', 'sh', '-c', 'exit 0'], { workspace, timeoutMs: 5_000 });
      return result.exitCode === 0 && !result.timedOut && !result.cancelled && !result.outputTooLarge;
    } catch { return false; } finally {
      await rm(workspace, { recursive: true, force: true }).catch(() => {});
    }
  })().then((value) => {
    isolationProbe = { at: Date.now(), value };
    return value;
  }).finally(() => { isolationProbeInFlight = null; });
  return isolationProbeInFlight;
}

// The root is a fresh directory on every run. Runtime directories are bind-mounted
// read-only; /etc, /home, /root, /proc and all host workspaces are absent.
const SETUP = String.raw`
set -eu
root=$1
workspace=$2
cwd=$3
shift 3
for d in /usr/bin /usr/lib /lib /lib64; do
  if [ -e "$d" ]; then
    mkdir -p "$root$d"
    mount --bind "$d" "$root$d"
    mount -o remount,bind,ro "$root$d"
  fi
done
if [ -e /usr/local/bin/node ]; then
  mkdir -p "$root/usr/local/bin"
  : > "$root/usr/local/bin/node"
  mount --bind /usr/local/bin/node "$root/usr/local/bin/node"
  mount -o remount,bind,ro "$root/usr/local/bin/node"
fi
mkdir -p "$root/tmp" "$root/workspace" "$root/dev" "$root/etc"
mount --bind "$workspace" "$root/workspace"
mount -t tmpfs tmpfs "$root/tmp"
: > "$root/dev/null"
: > "$root/dev/urandom"
mount --bind /dev/null "$root/dev/null"
mount --bind /dev/urandom "$root/dev/urandom"
cp /etc/ld.so.cache "$root/etc/ld.so.cache" 2>/dev/null || true
/bin/busybox chroot "$root" /bin/busybox sh -c 'cwd=$1; shift; cd "/workspace/$cwd" && exec "$@"' omux-command "$cwd" "$@"
`;

function killTree(child: ReturnType<typeof spawn>): void {
  if (child.pid == null || child.killed) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already exited */ } }
}

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'omux-sandbox-'));
  await mkdir(path.join(root, 'bin'), { mode: 0o700 });
  await copyFile('/bin/busybox', path.join(root, 'bin', 'busybox'));
  // BusyBox applets and the two language runtimes are available without mounting
  // a writable host /bin directory.
  for (const applet of ['sh', 'ls', 'cat', 'echo', 'printf', 'pwd', 'env', 'grep', 'sed', 'awk', 'find', 'sort', 'head', 'tail', 'wc', 'touch', 'mkdir', 'rm', 'cp', 'mv', 'chmod', 'ln', 'sleep', 'date', 'uname', 'id', 'which', 'test', '[']) {
    await symlink('busybox', path.join(root, 'bin', applet)).catch(() => {});
  }
  await symlink('/usr/bin/python3', path.join(root, 'bin', 'python3')).catch(() => {});
  await symlink('/usr/local/bin/node', path.join(root, 'bin', 'node')).catch(() => {});
  await symlink('/usr/bin/git', path.join(root, 'bin', 'git')).catch(() => {});
  return root;
}

/** Run a host process with a scrubbed environment. Used only for explicit ADB adapter calls. */
export async function runHostProcess(
  command: string[], options: ProcessOptions = {},
): Promise<ProcessResult> {
  return runProcess(command, { ...options, isolated: false });
}

/** Run a command in the scratch-root sandbox. No unsafe fallback is provided. */
export async function runIsolated(
  command: string[], options: ProcessOptions & { workspace: string },
): Promise<ProcessResult> {
  if (!linuxSandboxAvailable()) throw new Error('Isolated Linux execution is unavailable on this worker');
  const cwd = options.cwd ?? '.';
  if (path.isAbsolute(cwd) || cwd.includes('\\') || cwd.split('/').some((part) => part === '..' || part === '')) {
    throw new Error('Invalid workspace working directory');
  }
  const root = await makeRoot();
  try {
    return await runProcess(command, { ...options, isolated: true, root, workspace: options.workspace, cwd });
  } finally {
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

type InternalOptions = ProcessOptions & {
  isolated: boolean;
  root?: string;
  workspace?: string;
};

async function runProcess(command: string[], options: InternalOptions): Promise<ProcessResult> {
  if (!command.length || command.some((part) => typeof part !== 'string' || part.includes('\0'))) throw new Error('Invalid process command');
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? 30_000, 100), 120_000);
  const maxOutputBytes = Math.min(
    Math.max(options.maxOutputBytes ?? (options.isolated ? MAX_OUTPUT : 1024 * 1024), 1024),
    options.isolated ? MAX_OUTPUT : 4 * 1024 * 1024,
  );
  let child: ReturnType<typeof spawn>;
  if (options.isolated) {
    const networkFlag = options.network === true ? [] : ['-n'];
    child = spawn('/usr/bin/unshare', [
      '-Ur', ...networkFlag, '-m', '/bin/sh', '-c', SETUP, 'omux-sandbox',
      options.root!, options.workspace!, options.cwd ?? '.', ...command,
    ], { env: cleanEnv, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } else {
    child = spawn(command[0], command.slice(1), {
      env: cleanEnv, detached: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: options.cwd && options.workspace ? options.workspace : undefined,
    });
  }
  let stdout = '';
  let stderr = '';
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let timedOut = false;
  let cancelled = false;
  let outputTooLarge = false;
  let signal: string | undefined;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abort = () => { cancelled = true; killTree(child); };
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) abort();
  const collect = (kind: 'stdout' | 'stderr', chunk: Buffer) => {
    const current = kind === 'stdout' ? stdoutBytes : stderrBytes;
    const remaining = maxOutputBytes - current;
    if (chunk.length > remaining) {
      outputTooLarge = true;
      killTree(child);
      return;
    }
    const copy = Buffer.from(chunk);
    if (kind === 'stdout') { stdoutChunks.push(copy); stdout += copy.toString('utf8'); stdoutBytes += chunk.length; }
    else { stderrChunks.push(copy); stderr += copy.toString('utf8'); stderrBytes += chunk.length; }
  };
  if (!child.stdout || !child.stderr || !child.stdin) throw new Error('Process streams could not be opened');
  child.stdout.on('data', (chunk: Buffer) => collect('stdout', chunk));
  child.stderr.on('data', (chunk: Buffer) => collect('stderr', chunk));
  if (options.input) child.stdin.write(options.input);
  child.stdin.end();
  timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
  const result = await new Promise<ProcessResult>((resolve, reject) => {
    child.once('error', (error) => { if (!settled) { settled = true; reject(error); } });
    child.once('close', (code, closingSignal) => {
      if (settled) return;
      settled = true;
      signal = closingSignal ?? undefined;
      resolve({ exitCode: code, stdout: stdout.slice(0, maxOutputBytes), stderr: stderr.slice(0, maxOutputBytes), stdoutData: Buffer.concat(stdoutChunks).subarray(0, maxOutputBytes), timedOut, cancelled, outputTooLarge, ...(signal ? { signal } : {}) });
    });
  }).finally(() => {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  });
  return result;
}
