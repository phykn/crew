import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { fillEnv } from '../files/crew';
import { setTimeout as delay } from 'node:timers/promises';

export class OpenCodeRequestError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
    route: string,
  ) {
    super(`OpenCode returned ${status} for ${route}: ${detail.slice(0, 500)}`);
  }
}

// Where OpenCode 1 is found when the user names no file: OpenWork's copy, the installers' folders, then PATH
export function openCodeCandidates(platform = process.platform, env = process.env, home = homedir()) {
  const win = platform === 'win32';
  // Paths are built for the platform asked about, which tests name apart from the one they run on
  const { join, delimiter } = win ? path.win32 : path.posix;
  const name = win ? 'opencode.exe' : 'opencode';
  const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const openWork = win
    ? ['@openworkdesktop', 'OpenWork'].flatMap((app) => [
        join(local, 'Programs', app, 'resources', 'sidecars', name),
        join(local, 'Programs', app, name),
      ])
    : platform === 'darwin'
      ? ['/Applications', join(home, 'Applications')].map((dir) =>
          join(dir, 'OpenWork.app', 'Contents', 'Resources', 'sidecars', name),
        )
      : [];
  // An app opened from the Finder gets a bare PATH, so Homebrew's folders are named here
  const brew = platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : [];
  const search = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  return [...openWork, ...[join(home, '.opencode', 'bin'), ...brew, ...search].map((dir) => join(dir, name))];
}

export function findOpenCode(configured: string | null, candidates = openCodeCandidates()) {
  return (configured ? [configured] : candidates).find((file) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

// Only the providers of the user's OpenCode and OpenWork configs: their plugins and MCP servers could stall a run
export function sharedProviders(home = homedir(), env = process.env) {
  const read = (file: string) => {
    try {
      const { provider } = JSON.parse(readFileSync(file, 'utf8'));
      return provider && typeof provider === 'object' ? provider : {};
    } catch {
      // No such config, or one that cannot be read: it adds no providers
      return {};
    }
  };
  const provider = {
    ...read(path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'opencode', 'opencode.json')),
    ...read(path.join(home, '.config', 'openwork', 'runtime-opencode-config.json')),
  };
  return Object.keys(provider).length ? { provider: fillEnv(provider, env) } : {};
}

// OpenCode keeps the keys the user logged in with apart from its config, so each start copies them into the run's data
export function shareLogin(data: string, home = homedir(), env = process.env) {
  const from = path.join(env.XDG_DATA_HOME ?? path.join(home, '.local', 'share'), 'opencode', 'auth.json');
  const into = path.join(data, 'opencode', 'auth.json');
  try {
    const auth = readFileSync(from);
    mkdirSync(path.dirname(into), { recursive: true });
    // Runs start side by side, so each writes its own file and swaps it in whole
    const part = `${into}.${process.pid}.${randomBytes(4).toString('hex')}`;
    try {
      writeFileSync(part, auth, { mode: 0o600 });
      renameSync(part, into);
    } finally {
      // A swap Windows refused, while another host had the login open, leaves no copy of it behind
      rmSync(part, { force: true });
    }
  } catch (error) {
    // A user logged out of OpenCode leaves no login behind in crew either; any other failure keeps the last copy
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') rmSync(into, { force: true });
  }
}

// Windows holds a file a scanner or a closing program still has open, and a leftover temp folder must not fail the run
export async function clearDir(dir: string) {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

const preparing = new Map<string, Promise<void>>();
// A state whose install failed this app start, as offline, is not made to wait for it again until the next
const unprepared = new Set<string>();
const hosts = new Set<ChildProcess>();
// A host would outlive the app that quits without stopping its runs
process.once('exit', () => hosts.forEach((proc) => proc.kill()));

// OpenCode's first start installs a package, mute for minutes and begun again if cut short, so it runs once, alone, to its end
export async function prepareOpenCode(binary: string, state: string, signal: AbortSignal) {
  const ready = path.join(state, 'config-1', '.crew-ready');
  // Each OpenCode version pins its own package, so another version installs again
  const version = await openCodeVersion(binary);
  if (!version.startsWith('1.')) throw new Error(`crew runs on OpenCode 1, not ${version || 'an unknown version'}`);
  if (unprepared.has(state) || (existsSync(ready) && readFileSync(ready, 'utf8') === version)) return;
  let job = preparing.get(state);
  if (!job) {
    job = warmUp(binary, state, ready, version)
      .then((done) => void (done || unprepared.add(state)))
      .finally(() => preparing.delete(state));
    preparing.set(state, job);
  }
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    job.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const versions = new Map<string, Promise<string>>();

// The version a program reports, or '' for one that cannot say; OpenCode 2 refuses the flags crew starts OpenCode 1 with
export function openCodeVersion(binary: string) {
  let version = versions.get(binary);
  if (!version) {
    version = promisify(execFile)(binary, ['--version'], { timeout: 30_000, windowsHide: true }).then(
      ({ stdout }) => stdout.trim(),
      () => '',
    );
    versions.set(binary, version);
  }
  return version;
}

async function warmUp(binary: string, state: string, ready: string, version: string) {
  const dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
  const signal = AbortSignal.timeout(20 * 60_000);
  let host: OpenCodeHost | undefined;
  try {
    const config = path.join(dir, 'opencode.json');
    await writeFile(config, JSON.stringify({ autoupdate: false, share: 'disabled', tools: { '*': false } }));
    host = await startOpenCode(binary, dir, state, config, signal);
    const plugin = path.join(state, 'config-1', 'opencode', 'node_modules', '@opencode-ai', 'plugin', 'package.json');
    // Ready once the package is there; a failed install, as offline, leaves the server answering without it
    let installed = 0;
    for (let answered = 0; installed < 8 && answered < 30; ) {
      await delay(2000, undefined, { signal });
      const ok = await host.request('/path', { signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) }).then(
        () => true,
        () => false,
      );
      answered = ok ? answered + 1 : 0;
      installed = ok && existsSync(plugin) ? installed + 1 : 0;
    }
    if (installed === 8) writeFileSync(ready, version);
    return installed === 8;
  } catch (error) {
    if ((error as Error).name === 'TimeoutError')
      throw new Error('OpenCode did not finish preparing within 20 minutes');
    throw error;
  } finally {
    await host?.close();
    await clearDir(dir);
  }
}

export async function startOpenCode(binary: string, dir: string, state: string, config: string, signal: AbortSignal) {
  signal.throwIfAborted();
  // OpenCode 2 left its own database in data/, which OpenCode 1 refuses to open
  const data = path.join(state, 'data-1');
  shareLogin(data);
  const password = randomBytes(32).toString('base64url');
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  // --pure keeps OpenCode's own plugins out, so no tool reaches the model past the guard
  const proc = spawn(binary, ['serve', '--pure', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: dir,
    env: {
      ...windowsEnv(),
      ...networkEnv(),
      PATH: process.env.PATH,
      // OpenCode blocks for minutes installing a package into its config folder and npm's cache, so both outlive the run
      HOME: path.join(state, 'home-1'),
      USERPROFILE: path.join(state, 'home-1'),
      XDG_DATA_HOME: data,
      XDG_CONFIG_HOME: path.join(state, 'config-1'),
      XDG_CACHE_HOME: path.join(dir, 'cache'),
      // OpenCode's install lock lives here, so hosts started side by side take turns
      XDG_STATE_HOME: path.join(state, 'state-1'),
      OPENCODE_CONFIG: config,
      // Configs in folders above the workspace would merge over the run's own, guard included
      OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      OPENCODE_SERVER_PASSWORD: password,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let said = '';
  proc.stderr.on('data', (chunk) => {
    said = (said + chunk).slice(-2000);
  });
  const lines = createInterface({ input: proc.stdout });
  hosts.add(proc);
  const exited = new Promise<void>((resolve) =>
    proc.once('close', () => {
      hosts.delete(proc);
      resolve();
    }),
  );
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
      // A cold start on Windows waits on the virus scanner
      const startup = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      const abort = () => reject(startup.reason);
      startup.addEventListener('abort', abort, { once: true });
      proc.once('error', reject);
      proc.once('close', (code) =>
        reject(new Error(`OpenCode exited during startup (${code})${said.trim() ? `: ${said.trim()}` : ''}`)),
      );
      lines.on('line', (line) => {
        const address = listeningOn(line);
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

export type OpenCodeHost = Awaited<ReturnType<typeof startOpenCode>>;

// OpenCode 1 says "opencode server listening on <url>"; a Windows console may end the line with a carriage return
export function listeningOn(line: string) {
  return /server listening on (http:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?\s*$/.exec(line)?.[1];
}

// A Windows program cannot start without these, and the env above replaces the whole environment
// Behind a company proxy neither the install nor a hosted provider is reached without these
export function networkEnv() {
  const keep = [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'no_proxy',
    'NODE_EXTRA_CA_CERTS',
  ];
  return Object.fromEntries(keep.flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])));
}

export function windowsEnv() {
  if (process.platform !== 'win32') return {};
  const keep = ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA'];
  return Object.fromEntries(keep.flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])));
}
