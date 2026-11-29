import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';

export const openCodeBinary = '/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2';

export class OpenCodeRequestError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
    route: string,
  ) {
    super(`OpenCode returned ${status} for ${route}: ${detail.slice(0, 500)}`);
  }
}

// OpenCode caches the model catalog between starts, so the Connect list can go stale while the
// gateway's free models rotate; dropping the cache makes every start fetch the fresh list
export function resetModelCatalog(data: string) {
  try {
    const file = path.join(data, 'opencode', 'opencode.db');
    if (!existsSync(file)) return;
    const db = new DatabaseSync(file);
    try {
      // A short wait, since a busy record only means a stale catalog for one start
      db.exec("PRAGMA busy_timeout = 500; DELETE FROM kv WHERE key LIKE 'models-dev:v2:catalog%'");
    } finally {
      db.close();
    }
  } catch {
    // No database yet or busy with a closing instance: the cached list stays and still works
  }
}

export function openWorkConfigFile(home = homedir()) {
  return path.join(home, '.config', 'openwork', 'opencode-v2', 'state', 'config', 'opencode.json');
}

// OpenWork's opencode config holds the user's provider connections; crew reuses just those, written
// beside its own config: the desktop's plugins reach for OpenWork's own servers, and one that
// cannot answer disables the whole MCP subsystem, which once stalled runs for their whole wait
export function sharedOpenWorkConfig(into: string, from = openWorkConfigFile()) {
  try {
    const shared = JSON.parse(readFileSync(from, 'utf8'));
    if (!shared.providers) return {};
    mkdirSync(into, { recursive: true });
    writeFileSync(path.join(into, 'opencode.json'), JSON.stringify({ providers: shared.providers }), { mode: 0o600 });
    return { OPENCODE_CONFIG_DIR: into };
  } catch {
    // No OpenWork config, or one that cannot be read: the app runs on its own connections alone
    return {};
  }
}

export function openCodeEnvironment(dir: string, data: string, config: string) {
  return {
    PATH: process.env.PATH,
    HOME: dir,
    XDG_DATA_HOME: data,
    XDG_CONFIG_HOME: path.join(dir, 'config'),
    XDG_CACHE_HOME: path.join(dir, 'cache'),
    XDG_STATE_HOME: path.join(dir, 'state'),
    OPENCODE_CONFIG: config,
    ...sharedOpenWorkConfig(path.join(dir, 'config')),
  };
}

export async function startOpenCode(dir: string, data: string, config: string, signal: AbortSignal) {
  signal.throwIfAborted();
  resetModelCatalog(data);
  const password = randomBytes(32).toString('base64url');
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  const proc = spawn(openCodeBinary, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: dir,
    env: { ...openCodeEnvironment(dir, data, config), OPENCODE_SERVER_PASSWORD: password },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: proc.stdout });
  const exited = new Promise<void>((resolve) => proc.once('close', () => resolve()));
  const close = async () => {
    proc.kill();
    const deadline = setTimeout(() => proc.kill('SIGKILL'), 1500);
    deadline.unref();
    try {
      await exited;
    } finally {
      clearTimeout(deadline);
    }
  };
  try {
    const origin = await new Promise<string>((resolve, reject) => {
      const startup = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      const abort = () => reject(startup.reason);
      startup.addEventListener('abort', abort, { once: true });
      proc.once('error', reject);
      proc.once('exit', (code) => reject(new Error(`OpenCode exited during startup (${code})`)));
      lines.on('line', (line) => {
        const address = /^server listening on (http:\/\/127\.0\.0\.1:\d+)$/.exec(line)?.[1];
        if (address) resolve(address);
      });
    });
    lines.close();
    proc.stdout.resume();
    const request = async (route: string, options?: { body?: object; signal?: AbortSignal }) => {
      const res = await fetch(origin + route, {
        method: options?.body ? 'POST' : 'GET',
        body: options?.body && JSON.stringify(options.body),
        headers: { authorization, 'content-type': 'application/json' },
        signal: options?.signal ?? signal,
        redirect: 'error',
      });
      if (!res.ok) {
        throw new OpenCodeRequestError(res.status, await res.text(), route);
      }
      return res;
    };
    return { request, close };
  } catch (error) {
    await close();
    throw error;
  }
}
