// Signed gateway <-> worker protocol. This module deliberately uses Web Crypto,
// which is available in both Node and the Deno edge runtime.

export const WORKER_PROTOCOL = 'omux-worker-v1';
export const WORKER_CLOCK_SKEW_MS = 5 * 60 * 1000;

export type WorkerApproval = { id: string; approved: true; workerId?: string };
export type WorkerExecutionRequest = {
  principal: string;
  tool: string;
  args?: Record<string, unknown>;
  approval?: WorkerApproval;
};
export type WorkerExecutionResult = {
  id: string;
  principal: string;
  tool: string;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'awaiting_approval';
  ok: boolean;
  result?: unknown;
  error?: string;
  approvalRequired?: boolean;
  startedAt: string;
  finishedAt?: string;
};

const encoder = new TextEncoder();
const bytesToHex = (bytes: ArrayBuffer | Uint8Array): string => {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return [...array].map((b) => b.toString(16).padStart(2, '0')).join('');
};

async function hmac(secret: string, value: string): Promise<string> {
  if (secret.length < 32) throw new Error('Worker secret must contain at least 32 characters');
  const key = await globalThis.crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const signature = await globalThis.crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return bytesToHex(signature);
}

function equalHex(a: string, b: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

/** The exact bytes signed by the gateway and verified by the worker. */
export function workerSignatureInput(
  method: string, path: string, timestamp: string, nonce: string, rawBody: string,
): string {
  return [WORKER_PROTOCOL, method.toUpperCase(), path, timestamp, nonce, rawBody].join('\n');
}

export async function signWorkerRequest(
  secret: string, method: string, path: string, rawBody = '', now = Date.now(),
): Promise<Record<string, string>> {
  const timestamp = String(now);
  const nonce = globalThis.crypto.randomUUID();
  const signature = await hmac(secret, workerSignatureInput(method, path, timestamp, nonce, rawBody));
  return {
    'x-muxi-worker': WORKER_PROTOCOL,
    'x-muxi-timestamp': timestamp,
    'x-muxi-nonce': nonce,
    'x-muxi-signature': signature,
  };
}

export async function verifyWorkerRequest(
  secret: string, method: string, path: string, rawBody: string,
  headers: Headers | Record<string, string | undefined>, now = Date.now(),
  recentNonces?: Set<string> | Map<string, number>,
): Promise<boolean> {
  const get = (name: string): string => {
    if (headers instanceof Headers) return headers.get(name) ?? '';
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? headers[key] ?? '' : '';
  };
  if (get('x-muxi-worker') !== WORKER_PROTOCOL) return false;
  const timestamp = get('x-muxi-timestamp');
  const nonce = get('x-muxi-nonce');
  const supplied = get('x-muxi-signature');
  if (!/^\d{13}$/.test(timestamp) || !/^[a-f0-9-]{36}$/i.test(nonce)) return false;
  const age = Math.abs(now - Number(timestamp));
  const nonceExpiry = recentNonces instanceof Map ? recentNonces.get(nonce) : undefined;
  const replayed = recentNonces instanceof Map
    ? nonceExpiry !== undefined && nonceExpiry > now
    : (recentNonces?.has(nonce) ?? false);
  if (age > WORKER_CLOCK_SKEW_MS || replayed) return false;
  const expected = await hmac(secret, workerSignatureInput(method, path, timestamp, nonce, rawBody));
  if (!equalHex(expected, supplied)) return false;
  if (recentNonces instanceof Map) recentNonces.set(nonce, Number(timestamp) + WORKER_CLOCK_SKEW_MS);
  else recentNonces?.add(nonce);
  return true;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
}

export function redactSecrets(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value ?? '');
  return text
    .replace(/\b(?:sk|gsk|nvapi|AIza|oc_sk)[-_A-Za-z0-9]{12,}/g, '[key]')
    .replace(/\b(?:Bearer\s+)[A-Za-z0-9._-]{20,}/gi, '[token]')
    .replace(/\b(password|passwd|token|api[_-]?key|secret|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/(["'](?:password|passwd|token|api[_-]?key|secret|authorization)["']\s*:\s*)["'][^"']*["']/gi, '$1"[redacted]"');
}

export function safeError(value: unknown, max = 500): string {
  const text = value instanceof Error ? value.message : String(value ?? 'Unknown worker error');
  // Worker errors are returned to the caller, never written to audit logs verbatim.
  return redactSecrets(text)
    .replace(/https?:\/\/[^\s]+/gi, '[worker-url]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/(?:[A-Za-z]:)?\/(?:home|Users|root|tmp|var|opt|srv|usr|etc|workspace)(?:\/[^\s'"]*)?/g, '[path]')
    .slice(0, max);
}
