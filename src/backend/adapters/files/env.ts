import { spawn } from 'node:child_process';

const MARK = '__crew_env__';
// What the shell itself sets says nothing about the user's setup
const OWN = new Set(['SHLVL', 'PWD', 'OLDPWD', '_']);

// The environment the user's login shell builds, read once; empty if the shell cannot say within a few seconds. The
// system's env prints it, since a packaged app cannot run as Node and would open itself again, copy after copy
export function loginEnv(shell: string, patience = 5000): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    const child = spawn(shell, ['-ilc', `printf %s ${MARK}; /usr/bin/env -0; printf %s ${MARK}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    const done = (said: string) => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.unref();
      const pairs = said.split('\0').filter(Boolean);
      resolve(
        Object.fromEntries(
          pairs
            .map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)])
            .filter(([key]) => !OWN.has(key)),
        ),
      );
    };
    const timer = setTimeout(() => {
      // An interactive shell shrugs off the polite signal
      child.kill('SIGKILL');
      done('');
    }, patience);
    child.on('error', () => done(''));
    child.on('close', () => done(''));
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      out += text;
      // Taken as soon as it is whole, since something the shell left running can hold its output open
      const parts = out.split(MARK);
      if (parts.length > 2) done(parts[1]);
    });
  });
}

// An app opened from the Finder or a desktop menu gets a bare PATH and none of the shell's exports, which the user's MCP
// servers (npx, uvx) and provider keys rely on; what the app was given itself still wins, the PATH aside
export function withLoginEnv(env: NodeJS.ProcessEnv, login: Record<string, string>) {
  for (const [key, value] of Object.entries(login)) if (key === 'PATH' || env[key] === undefined) env[key] = value;
}
