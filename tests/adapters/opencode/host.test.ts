import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { findOpenCode, listeningOn, openCodeCandidates } from '../../../src/backend/adapters/opencode/host';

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

test("looks for the user's own program first, then OpenWork's", () => {
  const win = openCodeCandidates('win32', { LOCALAPPDATA: 'C:\\L', PATH: 'C:\\P;D:\\Q' }, 'C:\\H');
  expect(win.every((file) => file.endsWith('\\opencode.exe'))).toBe(true);
  expect(win).toContain('C:\\L\\Programs\\@openworkdesktop\\resources\\sidecars\\opencode.exe');
  expect(win).toContain('C:\\H\\.opencode\\bin\\opencode.exe');
  expect(win.slice(0, 3)).toEqual([
    'C:\\H\\.opencode\\bin\\opencode.exe',
    'C:\\P\\opencode.exe',
    'D:\\Q\\opencode.exe',
  ]);
  const mac = openCodeCandidates('darwin', { PATH: '' }, 'H');
  expect(mac[0]).toBe('H/.opencode/bin/opencode');
  expect(mac).toContain('/Applications/OpenWork.app/Contents/Resources/sidecars/opencode');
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
