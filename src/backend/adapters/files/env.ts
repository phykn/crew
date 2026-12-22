import { execFileSync } from 'node:child_process';

const MARK = '__crew_env__';
// What the shell itself sets says nothing about the user's setup
const OWN = new Set(['SHLVL', 'PWD', 'OLDPWD', '_']);

// The environment the user's login shell builds, read once; empty if the shell cannot say within a few seconds. The
// system's env prints it, since a packaged app cannot run as Node and would open itself again, copy after copy
export function loginEnv(shell: string): Record<string, string> {
  try {
    const out = execFileSync(shell, ['-ilc', `printf %s ${MARK}; /usr/bin/env -0; printf %s ${MARK}`], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const pairs = (out.split(MARK)[1] ?? '').split('\0').filter(Boolean);
    return Object.fromEntries(
      pairs
        .map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)])
        .filter(([key]) => !OWN.has(key)),
    );
  } catch {
    return {};
  }
}

// An app opened from the Finder or a desktop menu gets a bare PATH and none of the shell's exports, which the user's MCP
// servers (npx, uvx) and provider keys rely on; what the app was given itself still wins, the PATH aside
export function withLoginEnv(env: NodeJS.ProcessEnv, login: Record<string, string>) {
  for (const [key, value] of Object.entries(login)) if (key === 'PATH' || env[key] === undefined) env[key] = value;
}
