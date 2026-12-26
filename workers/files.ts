import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

const MAX_FILE_BYTES = 1024 * 1024;

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

/** Resolve a user-supplied relative path without following symlinks outside the workspace. */
export async function safeWorkspacePath(workspace: string, raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || !raw || raw.includes('\0') || raw.includes('\\') || path.isAbsolute(raw)) {
    throw new Error('Path must be a relative workspace path');
  }
  const parts = raw.split('/');
  if (parts.some((part) => part === '..' || part === '')) throw new Error('Path contains an invalid segment');
  const root = await realpath(workspace);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new Error('Symbolic links are not allowed');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      // A missing final path is fine; every existing ancestor was checked above.
      break;
    }
  }
  const resolved = path.resolve(root, raw);
  if (!inside(root, resolved)) throw new Error('Path escapes the workspace');
  return resolved;
}

function textOrBase64(bytes: Buffer): { encoding: 'utf8' | 'base64'; content: string } {
  const text = bytes.toString('utf8');
  if (!text.includes('\0') && Buffer.from(text, 'utf8').equals(bytes)) return { encoding: 'utf8', content: text };
  return { encoding: 'base64', content: bytes.toString('base64') };
}

function decodeBase64(value: string): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('Content is not valid base64');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw new Error('Content is not valid base64');
  return bytes;
}

async function checkedParent(workspace: string, target: string): Promise<void> {
  const root = await realpath(workspace);
  const parent = await realpath(path.dirname(target));
  if (!inside(root, parent)) throw new Error('Path escapes the workspace');
}

async function fileOperationUnsafe(workspace: string, args: Record<string, unknown>): Promise<unknown> {
  const action = String(args.action);
  const relative = String(args.path ?? '');
  if (action !== 'list' && action !== 'mkdir' && !relative) throw new Error('A path is required');
  const target = action === 'list' && !relative ? workspace : await safeWorkspacePath(workspace, relative || '.');
  if (action === 'list') {
    const entries = await readdir(target, { withFileTypes: true });
    return entries.slice(0, 200).map((entry) => ({
      name: entry.name, type: entry.isDirectory() ? 'directory' : entry.isSymbolicLink() ? 'symlink' : 'file',
    }));
  }
  if (action === 'read') {
    const base = path.posix.basename(relative).toLowerCase();
    const normalized = relative.split('/').filter((part) => part !== '.').join('/').toLowerCase();
    if (base === '.env' || base.startsWith('.env.') || base === '.gitconfig' || base === '.git-credentials'
      || base === '.npmrc' || base === '.netrc' || base === 'credentials.json' || base === 'secrets.json'
      || base === 'id_rsa' || base === 'id_dsa' || base === 'id_ecdsa' || base === 'id_ed25519'
      || base.endsWith('.pem') || base.endsWith('.key')
      || normalized === '.git/config' || normalized.endsWith('/.git/config')) {
      throw new Error('File read is not permitted for sensitive paths');
    }
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('File is missing, not a file, or too large');
      return { path: relative, ...textOrBase64(await handle.readFile()) };
    } finally { await handle.close(); }
  }
  if (action === 'stat') {
    const info = await lstat(target);
    if (info.isSymbolicLink()) throw new Error('Symbolic links are not allowed');
    return { path: relative, size: info.size, type: info.isDirectory() ? 'directory' : 'file' };
  }
  if (action === 'mkdir') {
    await mkdir(target, { recursive: args.recursive === true, mode: 0o700 });
    const root = await realpath(workspace);
    if (!inside(root, await realpath(target))) throw new Error('Path escapes the workspace');
    return { path: relative, created: true };
  }
  if (action === 'write') {
    if (relative === '.' || relative === '') throw new Error('Refusing to overwrite the workspace root');
    if (typeof args.content !== 'string' || args.content.length > MAX_FILE_BYTES * 2) throw new Error('Content is too large');
    const bytes = args.encoding === 'base64' ? decodeBase64(args.content) : Buffer.from(args.content, 'utf8');
    if (bytes.length > MAX_FILE_BYTES) throw new Error('File is too large');
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await checkedParent(workspace, target);
    const handle = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try { await handle.chmod(0o600); await handle.writeFile(bytes); } finally { await handle.close(); }
    return { path: relative, bytes: bytes.length, written: true };
  }
  if (action === 'delete') {
    if (relative === '.' || relative === '') throw new Error('Refusing to delete the workspace root');
    await rm(target, { recursive: args.recursive === true, force: false });
    return { path: relative, deleted: true };
  }
  throw new Error('Unsupported file action');
}

export async function fileOperation(workspace: string, args: Record<string, unknown>): Promise<unknown> {
  try { return await fileOperationUnsafe(workspace, args); } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error('File or directory was not found');
    if (code === 'EACCES' || code === 'EPERM') throw new Error('File operation was not permitted');
    if (error instanceof Error && /^(Path|Symbolic|File|Content|Refusing|Unsupported)/.test(error.message)) throw error;
    throw new Error('File operation failed');
  }
}
