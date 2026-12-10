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

test.skipIf(process.platform === 'win32')(
  "takes the user's file over the usual places, a program that is there, and one crew supports before one it does not",
  async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'crew-host-'));
    const program = async (name: string, version: string) => {
      const file = path.join(dir, name);
      await writeFile(file, `#!/bin/sh\necho ${version}\n`);
      await chmod(file, 0o755);
      return file;
    };
    const newer = await program('newer', 'opencode v2.3.0');
    const found = await program('opencode', '1.18.33');
    const missing = path.join(dir, 'absent');
    expect(await findOpenCode(null, [missing, newer, found])).toEqual({ binary: found, version: '1.18.33' });
    expect(await findOpenCode(missing, [found])).toBeUndefined();
    // A file the user named is the only one looked at, so its version is what the refusal names
    expect(await findOpenCode(newer, [found])).toEqual({ binary: newer, version: '2.3.0' });
    expect(await findOpenCode(null, [newer])).toEqual({ binary: newer, version: '2.3.0' });
    expect(await findOpenCode(null, [dir])).toBeUndefined();
  },
);
