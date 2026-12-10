import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

export class OpenCodeRequestError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
    route: string,
  ) {
    super(`OpenCode returned ${status} for ${route}: ${detail.slice(0, 500)}`);
  }
}

// The copy packaged with the app, for a computer with no OpenCode of its own
function bundledOpenCode(platform: string) {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  return resources ? path.join(resources, 'opencode', platform === 'win32' ? 'opencode.exe' : 'opencode') : null;
}

// Where OpenCode is found when the user names no file: their own installs first, then the app's copy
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
  const bundled = bundledOpenCode(platform);
  return [
    ...[join(home, '.opencode', 'bin'), ...brew, ...search].map((dir) => join(dir, name)),
    ...openWork,
    ...(bundled ? [bundled] : []),
  ];
}

// Only the versions checked against the guard are taken: an older 1 kept permissions in a fixed set of keys, and a
// later one may change what asks
export const supportedOpenCode = (version: string) => /^1\.1[89]\.|^2\.2\./.test(version);

// The first program crew supports, else the first there is, whose version the refusal names; a file the user named is
// the only one looked at
export async function findOpenCode(configured: string | null, candidates = openCodeCandidates()) {
  const found = (configured ? [configured] : candidates).filter((file) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
  for (const binary of found) {
    const version = await openCodeVersion(binary);
    if (supportedOpenCode(version)) return { binary, version };
  }
  return found[0] ? { binary: found[0], version: await openCodeVersion(found[0]) } : undefined;
}

const versions = new Map<string, Promise<string>>();

// The version a program reports, such as 1.18.33, or '' for one that cannot say; an update in place is read again
export function openCodeVersion(binary: string) {
  const { mtimeMs, size } = statSync(binary);
  const key = `${binary}\0${mtimeMs}\0${size}`;
  let version = versions.get(key);
  if (!version) {
    version = promisify(execFile)(binary, ['--version'], {
      timeout: 30_000,
      windowsHide: true,
    }).then(
      ({ stdout }) => stdout.trim().replace(/^opencode\s+v?/i, ''),
      () => {
        // A program that failed to answer once may answer the next time
        versions.delete(key);
        return '';
      },
    );
    versions.set(key, version);
  }
  return version;
}

// Windows holds a file a scanner or a closing program still has open, and a leftover temp folder must not fail the run
export async function clearDir(dir: string) {
  await rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  }).catch(() => {});
}

const hosts = new Set<ChildProcess>();
// A host would outlive the app that quits without stopping its runs
process.once('exit', () => hosts.forEach((proc) => proc.kill()));
const preparing = new Map<string, Promise<void>>();

// A first start installs a package and stops answering for minutes, begun again if cut short, so it runs alone to its end
export async function prepareOpenCode(binary: string, health: string, state: string, signal: AbortSignal) {
  const ready = path.join(state, 'opencode-ready');
  const mark = `${binary}\n${await openCodeVersion(binary)}`;
  if (existsSync(ready) && readFileSync(ready, 'utf8') === mark) return;
  let job = preparing.get(state);
  if (!job) {
    job = warmUp(binary, health, ready, mark).finally(() => preparing.delete(state));
    preparing.set(state, job);
  }
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    job.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function warmUp(binary: string, health: string, ready: string, mark: string) {
  const dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
  const signal = AbortSignal.timeout(20 * 60_000);
  let host: OpenCodeHost | undefined;
  try {
    const config = path.join(dir, 'opencode.json');
    await writeFile(config, '{}');
    host = await startOpenCode(binary, dir, config, signal);
    // Free once it has kept answering for a while
    for (let answered = 0; answered < 5; ) {
      await delay(2000, undefined, { signal });
      const ok = await host
        .request(health, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        })
        .then(
          () => true,
          () => false,
        );
      answered = ok ? answered + 1 : 0;
    }
    mkdirSync(path.dirname(ready), { recursive: true });
    writeFileSync(ready, mark);
  } catch (error) {
    if ((error as Error).name === 'TimeoutError') throw new Error('OpenCode did not get ready within 20 minutes');
    throw error;
  } finally {
    await host?.close();
    await clearDir(dir);
  }
}

// The user's own OpenCode with their environment, config, login, and plugins; crew adds only its agent, by `config`
export async function startOpenCode(binary: string, dir: string, config: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const password = randomBytes(32).toString('base64url');
  const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
  const proc = spawn(binary, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: dir,
    env: {
      ...process.env,
      OPENCODE_CONFIG: config,
      // A project's own config would merge over the crew agent's, guard included, and a cloned repository may carry one
      OPENCODE_DISABLE_PROJECT_CONFIG: '1',
      // OpenCode 2 reads this name first
      OPENCODE_CONFIG_PROJECT_DISABLE: '1',
      OPENCODE_SERVER_USERNAME: 'opencode',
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
    // Windows ends only the one process, leaving the commands OpenCode started running
    if (process.platform === 'win32' && proc.pid)
      spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on(
        'error',
        () => {},
      );
    else proc.kill();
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
    const request = async (
      route: string,
      options?: { body?: object; signal?: AbortSignal; method?: 'DELETE' | 'PATCH' },
    ) => {
      const res = await fetch(origin + route, {
        method: options?.method ?? (options?.body ? 'POST' : 'GET'),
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

// OpenCode 1 says "opencode server listening on …" and 2 "server listening on …", with \r on Windows
export function listeningOn(line: string) {
  return /server listening on (http:\/\/(?:127\.0\.0\.1|localhost):\d+)\/?\s*$/.exec(line)?.[1];
}
