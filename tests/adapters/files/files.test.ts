import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { DiskFiles } from '../../../src/backend/adapters/files/files';

test('a snapshot hashes the files a task may edit, leaving out tool folders and very large files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
  const write = (file: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write('src/a.js', 'a');
  write('node_modules/x/index.js', 'x');
  write('.crew/memory/coder.md', 'm');
  write('big.bin', Buffer.alloc(2_000_001));
  const files = new DiskFiles();
  const snap = files.snapshot(root);
  expect(Object.keys(snap)).toEqual(['src/a.js']);
  // A folder's hashes are keyed from the root, and a path not there yet is left out
  expect(files.hashes(root, [path.join(root, 'src'), path.join(root, 'gone.js')])).toEqual(snap);
  // A file not made yet still resolves through the real path of the folder it will go in
  expect(files.realPath(path.join(root, 'src', 'new.js'))).toBe(
    path.join(fs.realpathSync.native(root), 'src', 'new.js'),
  );
  expect([files.readText(path.join(root, 'none.md')), files.listFiles(path.join(root, 'none'))]).toEqual(['', []]);
});
