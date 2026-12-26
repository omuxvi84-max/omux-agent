import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { safeWorkspacePath } from './files';
import { runHostProcess, type ProcessResult } from './sandbox';
import { safeError } from './protocol';

const SERIAL = /^[a-zA-Z0-9._:-]{1,128}$/;
const DEVICE_ROOT = /^\/(?:sdcard|storage)\/[a-zA-Z0-9._/-]+$/;

type Device = { serial: string; state: string; details: string };
function parseDevices(text: string): Device[] {
  return text.split('\n').slice(1).map((line) => line.trim()).filter(Boolean).map((line) => {
    const [serial = '', state = 'unknown', ...rest] = line.split(/\s+/);
    return { serial, state, details: rest.join(' ') };
  }).filter((device) => SERIAL.test(device.serial));
}

export class AndroidWorker {
  constructor(private readonly options: { adbPath?: string; serial?: string } = {}) {}

  private get adb(): string { return this.options.adbPath || 'adb'; }

  async status(): Promise<{ configured: boolean; ready: boolean; deviceCount?: number; reason?: string }> {
    if (this.options.adbPath && !existsSync(this.options.adbPath)) return { configured: true, ready: false, reason: 'The configured adb executable does not exist.' };
    try {
      const version = await runHostProcess([this.adb, 'version'], { timeoutMs: 2_500 });
      if (version.exitCode !== 0) return { configured: true, ready: false, reason: 'adb is installed but did not answer.' };
      const listed = await runHostProcess([this.adb, 'devices'], { timeoutMs: 2_500 });
      if (listed.exitCode !== 0) return { configured: true, ready: false, reason: 'adb could not list devices.' };
      const devices = parseDevices(listed.stdout);
      const authorized = devices.filter((device) => device.state === 'device');
      if (this.options.serial && !authorized.some((device) => device.serial === this.options.serial)) {
        return { configured: true, ready: false, deviceCount: authorized.length, reason: 'The configured Android serial is not authorized.' };
      }
      if (!authorized.length) return { configured: true, ready: false, deviceCount: 0, reason: 'No authorized Android device is connected.' };
      if (!this.options.serial && authorized.length !== 1) {
        return { configured: true, ready: false, deviceCount: authorized.length, reason: 'Multiple Android devices are connected; set MUXI_ANDROID_SERIAL to choose one.' };
      }
      return { configured: true, ready: true, deviceCount: authorized.length };
    } catch {
      return { configured: false, ready: false, reason: 'Install adb and authorize a device, or set MUXI_ADB_PATH.' };
    }
  }

  private async run(args: string[], signal?: AbortSignal): Promise<ProcessResult> {
    if (signal?.aborted) throw new Error('Android command was cancelled');
    const result = await runHostProcess([this.adb, ...args], { timeoutMs: 30_000, maxOutputBytes: 1024 * 1024, signal });
    if (result.timedOut) throw new Error('Android command timed out');
    if (result.cancelled) throw new Error('Android command was cancelled');
    if (result.outputTooLarge) throw new Error('Android response was too large');
    if (result.exitCode !== 0) throw new Error(safeError(result.stderr || `adb exited ${result.exitCode}`));
    return result;
  }

  private async serial(requested: unknown, signal?: AbortSignal): Promise<string> {
    const listed = await this.run(['devices'], signal);
    const devices = parseDevices(listed.stdout).filter((device) => device.state === 'device');
    if (typeof requested === 'string' && requested) {
      if (!SERIAL.test(requested)) throw new Error('Invalid Android device serial');
      if (!devices.some((device) => device.serial === requested)) throw new Error('The requested Android device is not authorized');
      return requested;
    }
    if (this.options.serial) {
      if (!devices.some((device) => device.serial === this.options.serial)) throw new Error('The configured Android device is not authorized');
      return this.options.serial;
    }
    if (devices.length === 1) return devices[0].serial;
    throw new Error(devices.length ? 'Select one authorized Android device serial' : 'No authorized Android device is connected');
  }

  private async checked(args: string[], signal?: AbortSignal): Promise<void> { await this.run(args, signal); }

  async execute(principal: string, args: Record<string, unknown>, workspace: string, signal?: AbortSignal): Promise<unknown> {
    void principal; // The gateway signs the principal; ADB actions are operator-approved.
    const action = String(args.action);
    if (action === 'devices') {
      const result = await this.run(['devices', '-l'], signal);
      return { devices: parseDevices(result.stdout) };
    }
    const serial = await this.serial(args.serial, signal);
    const prefix = ['-s', serial];
    if (action === 'screen') {
      const capture = await this.run([...prefix, 'exec-out', 'screencap', '-p'], signal);
      const relative = `android/${crypto.randomUUID()}.png`;
      const target = await safeWorkspacePath(workspace, relative);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, capture.stdoutData, { mode: 0o600 });
      let hierarchy = '';
      let hierarchyError: string | undefined;
      if (args.hierarchical !== false) {
        try {
          await this.checked([...prefix, 'shell', 'uiautomator', 'dump', '/sdcard/omux-window.xml'], signal);
          const dump = await this.run([...prefix, 'exec-out', 'cat', '/sdcard/omux-window.xml'], signal);
          hierarchy = dump.stdout.slice(0, 60_000);
          await this.checked([...prefix, 'shell', 'rm', '-f', '/sdcard/omux-window.xml'], signal);
        } catch (error) { hierarchyError = safeError(error); }
      }
      return { path: relative, captured: true, hierarchy: hierarchy || null, hierarchyError, untrusted: true };
    }
    if (action === 'tap') {
      const x = Number(args.x); const y = Number(args.y);
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 100_000 || y > 100_000) throw new Error('Invalid tap coordinates');
      await this.checked([...prefix, 'shell', 'input', 'tap', String(x), String(y)], signal);
      return { tapped: true, x, y };
    }
    if (action === 'swipe') {
      const values = [args.x, args.y, args.x2, args.y2].map(Number);
      if (values.some((n) => !Number.isInteger(n) || n < 0 || n > 100_000)) throw new Error('Invalid swipe coordinates');
      const duration = Number(args.duration ?? 300);
      if (!Number.isInteger(duration) || duration < 1 || duration > 10_000) throw new Error('Invalid swipe duration');
      await this.checked([...prefix, 'shell', 'input', 'swipe', ...values.map(String), String(duration)], signal);
      return { swiped: true };
    }
    if (action === 'text') {
      if (typeof args.text !== 'string' || !args.text || args.text.length > 10_000 || /[\r\n\0]/.test(args.text)) throw new Error('Invalid Android text');
      // input text uses Android's %s escaping for spaces; quote for the remote shell.
      const escaped = args.text.replace(/%/g, '%%').replace(/ /g, '%s').replace(/'/g, `'\\''`);
      await this.checked([...prefix, 'shell', 'input', 'text', `'${escaped}'`], signal);
      return { entered: true };
    }
    if (action === 'pull') {
      if (typeof args.path !== 'string' || !DEVICE_ROOT.test(args.path) || args.path.includes('..')) throw new Error('Only shared Android storage paths can be pulled');
      if (typeof args.destination !== 'string') throw new Error('A workspace destination is required');
      const target = await safeWorkspacePath(workspace, args.destination);
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await this.run([...prefix, 'pull', args.path, target], signal);
      return { path: args.destination, pulled: true };
    }
    if (action === 'push') {
      if (typeof args.path !== 'string') throw new Error('A workspace source path is required');
      if (typeof args.destination !== 'string' || !DEVICE_ROOT.test(args.destination) || args.destination.includes('..')) throw new Error('Only shared Android storage destinations are allowed');
      const source = await safeWorkspacePath(workspace, args.path);
      await this.run([...prefix, 'push', source, args.destination], signal);
      return { destination: args.destination, pushed: true };
    }
    throw new Error('Unsupported Android action. Notifications require a native permission-gated plugin; ADB has no portable post-notification API.');
  }
}
