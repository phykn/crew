import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import {
  findOpenCode,
  listeningOn,
  openCodeCandidates,
  shareLogin,
  sharedProviders,
} from '../../../src/backend/adapters/opencode/host';

let dir: string;

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("reads OpenCode 1's start line, a Windows carriage return included", () => {
  expect(listeningOn('opencode server listening on http://127.0.0.1:4096')).toBe('http://127.0.0.1:4096');
  expect(listeningOn('opencode server listening on http://127.0.0.1:51234\r')).toBe('http://127.0.0.1:51234');
  expect(listeningOn('server listening on http://127.0.0.1:7/')).toBe('http://127.0.0.1:7');
  expect(listeningOn('Warning: listening on http://example.com:80')).toBeUndefined();
});

test("looks for the platform's own program in OpenWork, the installer's folder, and PATH", () => {
  const win = openCodeCandidates('win32', { LOCALAPPDATA: 'C:\\L', PATH: 'C:\\P;D:\\Q' }, 'C:\\H');
  expect(win.every((file) => file.endsWith('\\opencode.exe'))).toBe(true);
  expect(win).toContain('C:\\L\\Programs\\@openworkdesktop\\resources\\sidecars\\opencode.exe');
  expect(win).toContain('C:\\H\\.opencode\\bin\\opencode.exe');
  expect(win.slice(-2)).toEqual(['C:\\P\\opencode.exe', 'D:\\Q\\opencode.exe']);
  const mac = openCodeCandidates('darwin', { PATH: '' }, 'H');
  expect(mac[0]).toBe('/Applications/OpenWork.app/Contents/Resources/sidecars/opencode');
  expect(mac.some((file) => file.includes('opencode2'))).toBe(false);
});

test("takes the user's file over the usual places, and only a program that is there", async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'crew-host-'));
  const found = path.join(dir, 'opencode');
  await writeFile(found, '');
  await chmod(found, 0o755);
  const missing = path.join(dir, 'absent');
  expect(findOpenCode(null, [missing, found])).toBe(found);
  expect(findOpenCode(missing, [found])).toBeUndefined();
  expect(findOpenCode(found, [])).toBe(found);
  expect(findOpenCode(null, [dir])).toBeUndefined();
});

test("shares the providers of the user's OpenCode and OpenWork configs, and nothing else", async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'crew-host-'));
  const ollama = { npm: '@ai-sdk/openai-compatible', options: { baseURL: 'http://localhost:11434/v1' } };
  await mkdir(path.join(dir, '.config', 'openwork'), { recursive: true });
  await writeFile(
    path.join(dir, '.config', 'openwork', 'runtime-opencode-config.json'),
    JSON.stringify({ provider: { ollama }, plugin: ['x'], mcp: { cloud: {} } }),
  );
  const xdg = path.join(dir, 'xdg');
  await mkdir(path.join(xdg, 'opencode'), { recursive: true });
  await writeFile(path.join(xdg, 'opencode', 'opencode.json'), JSON.stringify({ provider: { groq: {} }, mcp: {} }));
  expect(sharedProviders(dir, { XDG_CONFIG_HOME: xdg })).toEqual({ provider: { groq: {}, ollama } });
  expect(sharedProviders(path.join(dir, 'nobody'), {})).toEqual({});
});

test("copies the user's OpenCode login into the run's data, and drops it once the user logs out", async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'crew-host-'));
  const login = path.join(dir, '.local', 'share', 'opencode', 'auth.json');
  await mkdir(path.dirname(login), { recursive: true });
  await writeFile(login, '{"groq":{"type":"api","key":"k"}}');
  const data = path.join(dir, 'data');
  shareLogin(data, dir, {});
  const copy = path.join(data, 'opencode', 'auth.json');
  expect(await readFile(copy, 'utf8')).toBe('{"groq":{"type":"api","key":"k"}}');
  await rm(login);
  shareLogin(data, dir, {});
  expect(existsSync(copy)).toBe(false);
});
