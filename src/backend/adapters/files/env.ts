import { execFileSync } from 'node:child_process';

const MARK = '__crew_env__';
// What the shell itself sets, or what starting this program as Node adds, says nothing about the user's setup
const OWN = new Set(['ELECTRON_RUN_AS_NODE', 'SHLVL', 'PWD', 'OLDPWD', '_']);

// The environment the user's login shell builds, read once by running this program as Node inside it; empty if the
// shell cannot say within a few seconds
export function loginEnv(shell: string, execPath = process.execPath): Record<string, string> {
  const print = `process.stdout.write(${JSON.stringify(MARK)} + JSON.stringify(process.env) + ${JSON.stringify(MARK)})`;
  try {
    const out = execFileSync(shell, ['-ilc', `'${execPath.replace(/'/g, `'\\''`)}' -e '${print}'`], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
    const env = JSON.parse(out.split(MARK)[1] ?? '{}') as Record<string, string>;
    return Object.fromEntries(Object.entries(env).filter(([key]) => !OWN.has(key)));
  } catch {
    return {};
  }
}

// An app opened from the Finder or a desktop menu gets a bare PATH and none of the shell's exports, which the user's MCP
// servers (npx, uvx) and provider keys rely on; what the app was given itself still wins, the PATH aside
export function withLoginEnv(env: NodeJS.ProcessEnv, login: Record<string, string>) {
  for (const [key, value] of Object.entries(login)) if (key === 'PATH' || env[key] === undefined) env[key] = value;
}
