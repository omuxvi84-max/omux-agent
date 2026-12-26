import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { CredentialVault } from './credentials';
import { safeError } from './protocol';
import { safeWorkspacePath } from './files';

const PRIVATE_IPV4 = (value: string): boolean => {
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
};

function privateIpv6(host: string): boolean {
  const value = host.toLowerCase().split('%')[0];
  if (value === '::' || value === '::1' || value.startsWith('::ffff:') || value.includes('ffff:')) return true;
  const first = value.split(':')[0];
  if (!first) return true;
  const prefix = Number.parseInt(first, 16);
  if (!Number.isFinite(prefix)) return true;
  return (prefix >= 0xfc00 && prefix <= 0xfdff) || (prefix >= 0xfe80 && prefix <= 0xfebf) || (prefix >= 0xff00);
}

export function publicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return false;
  if (isIP(host) === 4) return !PRIVATE_IPV4(host);
  if (isIP(host) === 6) return !privateIpv6(host);
  return !host.endsWith('.local') && !host.endsWith('.internal') && !host.endsWith('.home') && !host.endsWith('.lan');
}

export async function assertPublicUrl(raw: unknown): Promise<URL> {
  if (typeof raw !== 'string' || raw.length > 2_000) throw new Error('A public http(s) URL is required');
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only public http(s) pages are allowed');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (url.username || url.password || !publicHostname(hostname)) throw new Error('Private, local, or credentialed URLs are not allowed');
  if (isIP(hostname)) return url;
  try {
    const addresses = await lookup(hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some((entry) => !publicHostname(entry.address))) throw new Error('URL resolves to a private address');
  } catch (error) {
    if (error instanceof Error && error.message.includes('private address')) throw error;
    throw new Error('URL could not be resolved safely');
  }
  return url;
}

type Session = { id: string; browser: Browser; context: BrowserContext; page: Page; principal: string; timer: ReturnType<typeof setTimeout> };

export class BrowserWorker {
  private readonly sessions = new Map<string, Session>();
  constructor(private readonly options: { executablePath?: string; headless?: boolean; vault?: CredentialVault | null }) {}

  async status(): Promise<{ configured: boolean; ready: boolean; reason?: string }> {
    const explicit = Boolean(this.options.executablePath || process.env.PLAYWRIGHT_BROWSERS_PATH);
    try {
      const { chromium } = await import('playwright-core');
      const configured = Boolean(this.options.executablePath || process.env.PLAYWRIGHT_BROWSERS_PATH || existsSync(chromium.executablePath()));
      if (!configured) return { configured: false, ready: false, reason: 'Install a Playwright Chromium browser or set MUXI_BROWSER_EXECUTABLE.' };
      if (this.options.executablePath && !existsSync(this.options.executablePath)) return { configured: true, ready: false, reason: 'The configured browser executable does not exist.' };
      let browser: Browser | undefined;
      try { browser = await this.launch(5_000); }
      catch { return { configured: true, ready: false, reason: 'The configured browser could not be started.' }; }
      await browser.close().catch(() => {});
      return { configured: true, ready: true };
    } catch {
      return { configured: explicit, ready: false, reason: 'Playwright is not installed or its browser is unavailable.' };
    }
  }

  private async launch(timeoutMs = 15_000): Promise<Browser> {
    const { chromium } = await import('playwright-core');
    return chromium.launch({
      headless: this.options.headless !== false,
      timeout: timeoutMs,
      ...(this.options.executablePath ? { executablePath: this.options.executablePath } : {}),
      args: ['--disable-dev-shm-usage'],
    });
  }

  private async session(id: string, principal: string): Promise<Session> {
    const session = this.sessions.get(id);
    if (!session || session.principal !== principal) throw new Error('Browser session was not found');
    return session;
  }

  private async newSession(principal: string): Promise<Session> {
    const browser = await this.launch();
    let context: BrowserContext;
    try {
      context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
    } catch (error) {
      await browser.close().catch(() => {});
      throw error;
    }
    const page = await context.newPage().catch(async (error) => {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
      throw error;
    });
    page.setDefaultTimeout(10_000);
    let id = crypto.randomUUID();
    while (this.sessions.has(id)) id = crypto.randomUUID();
    const timer = setTimeout(() => { void this.close(id); }, 10 * 60_000);
    timer.unref();
    const session: Session = { id, browser, context, page, principal, timer };
    this.sessions.set(id, session);
    // Validate every subsequent request as well as the initial navigation. This
    // blocks redirects and subresources to local/private addresses.
    try {
      await page.route('**/*', async (route) => {
        try {
          const url = new URL(route.request().url());
          if (url.protocol === 'http:' || url.protocol === 'https:') {
            // DNS resolution is repeated here: a public hostname at navigation
            // time must not become a private-address redirect later.
            await assertPublicUrl(url.toString());
          } else if (!['data:', 'blob:'].includes(url.protocol)) {
            return void route.abort();
          }
          await route.continue();
        } catch { await route.abort().catch(() => {}); }
      });
      return session;
    } catch (error) {
      this.sessions.delete(id);
      clearTimeout(timer);
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
      throw error;
    }
  }

  private async close(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    clearTimeout(session.timer);
    await session.context.close().catch(() => {});
    await session.browser.close().catch(() => {});
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }

  private async download(session: Session, download: { suggestedFilename(): string; saveAs(path: string): Promise<void> }, workspace: string): Promise<string> {
    const name = path.basename(download.suggestedFilename()).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'download';
    const relative = `downloads/${crypto.randomUUID()}-${name}`;
    const target = await safeWorkspacePath(workspace, relative);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await download.saveAs(target);
    return relative;
  }

  async execute(principal: string, args: Record<string, unknown>, workspace: string, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) throw new Error('Browser action was cancelled');
    const action = String(args.action);
    if (action === 'close') {
      if (typeof args.sessionId !== 'string') throw new Error('A session id is required');
      await this.session(args.sessionId, principal);
      await this.close(args.sessionId);
      return { closed: true };
    }
    let session: Session;
    let id = typeof args.sessionId === 'string' ? args.sessionId : '';
    if (!id && action === 'navigate') {
      session = await this.newSession(principal);
      id = session.id;
      if (signal?.aborted) {
        await this.close(id);
        throw new Error('Browser action was cancelled');
      }
    } else {
      if (!id) throw new Error('Navigate first or provide a session id');
      session = await this.session(id, principal);
    }
    const page = session.page;
    let secret: string | null = null;
    try {
      secret = typeof args.credentialRef === 'string' ? await this.options.vault?.get(args.credentialRef) ?? null : null;
    } catch { throw new Error('Credential could not be read'); }
    const closeOnAbort = () => { if (id) void this.close(id); };
    signal?.addEventListener('abort', closeOnAbort, { once: true });
    if (signal?.aborted) closeOnAbort();
    const clean = (error: unknown): Error => {
      let message = safeError(error);
      if (secret) message = message.split(secret).join('[credential]');
      return new Error(message);
    };
    try {
      if (action === 'navigate') {
        const url = await assertPublicUrl(args.url);
        await page.goto(url.toString(), { waitUntil: 'domcontentloaded' });
        return { sessionId: id, url: page.url(), title: (await page.title()).slice(0, 200) };
      }
      if (action === 'content') return { text: (await page.locator('body').innerText()).slice(0, 40_000), untrusted: true };
      if (action === 'screenshot') {
        const relative = typeof args.path === 'string' && args.path ? args.path : `screenshots/${crypto.randomUUID()}.png`;
        const target = await safeWorkspacePath(workspace, relative);
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await page.screenshot({ path: target, fullPage: true });
        return { sessionId: id, path: relative, captured: true };
      }
      if (action === 'click' || action === 'download') {
        if (typeof args.selector !== 'string' || !args.selector) throw new Error('A CSS selector is required');
        if (action === 'download') {
          const pending = page.waitForEvent('download');
          await page.click(args.selector);
          const download = await pending;
          return { sessionId: id, path: await this.download(session, download, workspace), downloaded: true };
        }
        await page.click(args.selector);
        return { sessionId: id, clicked: true };
      }
      if (action === 'fill') {
        if (typeof args.selector !== 'string' || (!secret && typeof args.text !== 'string')) throw new Error('Selector and text or a credential reference are required');
        if (await page.locator(args.selector).getAttribute('type') === 'password' && !secret) {
          throw new Error('Password fields require an encrypted credential reference');
        }
        const value = secret ?? args.text;
        if (typeof value !== 'string') throw new Error('A form value is required');
        await page.fill(args.selector, value);
        return { sessionId: id, filled: true, credentialUsed: Boolean(secret) };
      }
      if (action === 'select') {
        if (typeof args.selector !== 'string' || typeof args.value !== 'string') throw new Error('Selector and value are required');
        await page.selectOption(args.selector, args.value);
        return { sessionId: id, selected: true };
      }
      if (action === 'check') {
        if (typeof args.selector !== 'string') throw new Error('A CSS selector is required');
        await page.setChecked(args.selector, args.checked !== false);
        return { sessionId: id, checked: args.checked !== false };
      }
      if (action === 'upload') {
        if (typeof args.selector !== 'string' || typeof args.path !== 'string') throw new Error('Selector and workspace path are required');
        const target = await safeWorkspacePath(workspace, args.path);
        await page.setInputFiles(args.selector, target);
        return { sessionId: id, uploaded: true };
      }
      if (action === 'authenticate') {
        if (!secret || typeof args.selector !== 'string' || typeof args.submit !== 'string' || !args.submit
          || typeof args.successSelector !== 'string' || !args.successSelector) {
          throw new Error('An encrypted credential, username, submit and explicit success selectors are required');
        }
        let username = typeof args.username === 'string' ? args.username : '';
        let password = secret;
        if (secret.trim().startsWith('{')) {
          try {
            const pair = JSON.parse(secret) as { username?: unknown; password?: unknown };
            username = typeof pair.username === 'string' ? pair.username : username;
            password = typeof pair.password === 'string' ? pair.password : '';
          } catch { throw new Error('Credential is not valid JSON'); }
        }
        if (!password) throw new Error('Credential has no password');
        await page.fill(args.selector, username);
        const passwordSelector = typeof args.passwordSelector === 'string' ? args.passwordSelector : 'input[type="password"]';
        await page.fill(passwordSelector, password);
        const successSelector = args.successSelector as string;
        const navigation = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => null);
        await page.click(args.submit);
        await navigation;
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        const remainingPasswordFields = await page.locator('input[type="password"]').count();
        if (remainingPasswordFields > 0) throw new Error('Authentication could not be verified; the login form is still present');
        // Navigation alone is not proof that credentials were accepted. The
        // required selector must explicitly confirm the post-login state.
        await page.locator(successSelector).waitFor({ state: 'visible', timeout: 10_000 });
        return { sessionId: id, authenticated: true, verified: true, url: page.url(), credentialsReturned: false };
      }
      throw new Error('Unsupported browser action');
    } catch (error) {
      if (signal?.aborted) throw new Error('Browser action was cancelled');
      throw clean(error);
    } finally {
      signal?.removeEventListener('abort', closeOnAbort);
    }
  }
}
