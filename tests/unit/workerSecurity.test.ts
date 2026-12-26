import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertPublicUrl, publicHostname } from '../../workers/browser';
import { AndroidWorker } from '../../workers/android';
import { safeError, signWorkerRequest, verifyWorkerRequest } from '../../workers/protocol';
import { isolationAvailable, runIsolated } from '../../workers/sandbox';
import { validateJsonSchema } from '../../workers/schema';

const SECRET = 'worker-security-test-secret-with-at-least-32-characters';

describe('worker security boundaries', () => {
  it('blocks private and credentialed browser destinations', async () => {
    expect(publicHostname('8.8.8.8')).toBe(true);
    for (const host of ['127.0.0.1', '10.0.0.2', '169.254.1.1', '100.64.0.1', '::1', '[::1]', '::ffff:127.0.0.1', 'localhost', 'service.local']) {
      expect(publicHostname(host), host).toBe(false);
    }
    await expect(assertPublicUrl('https://127.0.0.1/admin')).rejects.toThrow();
    await expect(assertPublicUrl('https://user:password@example.com/login')).rejects.toThrow();
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow();
  });

  it('does not leak host paths or common credentials in errors', () => {
    const message = safeError('failed /home/user/private/file password=hunter2 https://user:pass@example.com sk-abcdefghijklmnop');
    expect(message).not.toContain('/home/user');
    expect(message).not.toContain('hunter2');
    expect(message).not.toContain('sk-abcdefghijklmnop');
    expect(message).not.toContain('user:pass');
  });

  it('expires replay nonces without clearing other live entries', async () => {
    const now = 1_700_000_000_000;
    const headers = await signWorkerRequest(SECRET, 'GET', '/health', '', now);
    const nonces = new Map<string, number>();
    expect(await verifyWorkerRequest(SECRET, 'GET', '/health', '', headers, now, nonces)).toBe(true);
    expect(nonces.size).toBe(1);
    expect(await verifyWorkerRequest(SECRET, 'GET', '/health', '', headers, now + 1, nonces)).toBe(false);
    expect(await verifyWorkerRequest(SECRET, 'GET', '/health', '', headers, now + 5 * 60 * 1000 + 1, nonces)).toBe(false);
  });

  it('validates nested MCP schemas and rejects remote references', () => {
    const schema = {
      type: 'object', additionalProperties: false, required: ['nested'],
      properties: { nested: { type: 'object', additionalProperties: false, required: ['count'], properties: { count: { type: 'integer' } } } },
    };
    expect(validateJsonSchema(schema, { nested: { count: 2 } })).toBeNull();
    expect(validateJsonSchema(schema, { nested: { count: '2' } })).toContain('whole number');
    expect(validateJsonSchema(schema, { nested: { count: 2 }, extra: true })).toContain('not permitted');
    expect(validateJsonSchema({ $ref: 'https://example.com/schema.json' }, {})).toContain('local');
    expect(validateJsonSchema({ type: 'object', properties: { count: { type: 'integer' } } }, { count: null })).toContain('whole number');
  });

  it('does not report Android ready when device selection is ambiguous', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omux-adb-test-'));
    const adb = path.join(root, 'adb');
    await writeFile(adb, `#!/bin/sh\ncase "$1" in\n  version) echo 'Android Debug Bridge version 1.0' ;;\n  devices) printf 'List of devices attached\\ndevice-one\\tdevice\\ndevice-two\\tdevice\\n' ;;\nesac\n`, { mode: 0o755 });
    const worker = new AndroidWorker({ adbPath: adb });
    const status = await worker.status();
    expect(status).toMatchObject({ configured: true, ready: false, deviceCount: 2 });
    expect(status.reason).toContain('MUXI_ANDROID_SERIAL');
  });

  it('does not inherit Git network opt-in for Python', async () => {
    if (!await isolationAvailable()) return;
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No network fixture port');
    const workspace = await mkdtemp(path.join(tmpdir(), 'omux-network-test-'));
    process.env.MUXI_WORKER_NETWORK = 'true';
    try {
      const result = await runIsolated(['/usr/bin/python3', '-I', '-c', `
import socket
s = socket.socket()
s.settimeout(1)
try:
    s.connect(('127.0.0.1', ${address.port}))
    print('network-reached')
except OSError:
    print('network-disabled')
finally:
    s.close()
`], { workspace, timeoutMs: 5_000 });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('network-disabled');
      expect(result.stdout).not.toContain('network-reached');
    } finally {
      delete process.env.MUXI_WORKER_NETWORK;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('probes isolation and keeps host files and environment out of scratch execution', async () => {
    if (!await isolationAvailable()) return;
    const workspace = await mkdtemp(path.join(tmpdir(), 'omux-isolation-test-'));
    process.env.OMUX_TEST_SECRET = 'must-not-cross-the-boundary';
    try {
      const result = await runIsolated(['/usr/bin/python3', '-I', '-c', `
import os
print(os.environ.get('OMUX_TEST_SECRET', 'environment-blocked'))
try:
    open('/etc/passwd').read()
    print('host-file-readable')
except OSError:
    print('host-file-blocked')
`], { workspace, timeoutMs: 5_000 });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('environment-blocked');
      expect(result.stdout).toContain('host-file-blocked');
      expect(result.stdout).not.toContain('must-not-cross-the-boundary');
    } finally {
      delete process.env.OMUX_TEST_SECRET;
    }
  });
});
