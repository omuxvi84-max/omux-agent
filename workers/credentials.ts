import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const PREFIX = 'omux-credentials-v1:';

/** AES-256-GCM credential vault. The key stays in the worker environment. */
export class CredentialVault {
  constructor(private readonly file: string, private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('MUXI_CREDENTIALS_KEY must decode to 32 bytes');
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): CredentialVault | null {
    const encoded = env.MUXI_CREDENTIALS_KEY ?? '';
    if (!encoded) return null;
    const key = Buffer.from(encoded, 'base64');
    return new CredentialVault(env.MUXI_CREDENTIALS_FILE || path.join(process.cwd(), '.omux-credentials.json'), key);
  }

  private async read(): Promise<Record<string, string>> {
    try {
      const value = JSON.parse(await readFile(this.file, 'utf8')) as Record<string, string>;
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
  }

  private async write(values: Record<string, string>): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    await writeFile(this.file, JSON.stringify(values), { mode: 0o600 });
    await chmod(this.file, 0o600);
  }

  async set(id: string, secret: string): Promise<void> {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id) || !secret || secret.length > 16_000) throw new Error('Invalid credential id or value');
    const values = await this.read();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    values[id] = `${PREFIX}${iv.toString('base64')}.${encrypted.toString('base64')}.${cipher.getAuthTag().toString('base64')}`;
    await this.write(values);
  }

  async get(id: string): Promise<string | null> {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) return null;
    const encoded = (await this.read())[id];
    if (!encoded?.startsWith(PREFIX)) return null;
    try {
      const [iv, data, tag] = encoded.slice(PREFIX.length).split('.').map((part) => Buffer.from(part, 'base64'));
      const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
      return null;
    }
  }

  async list(): Promise<string[]> {
    return Object.keys(await this.read()).sort();
  }

  async remove(id: string): Promise<boolean> {
    const values = await this.read();
    if (!(id in values)) return false;
    delete values[id];
    await this.write(values);
    return true;
  }
}
