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

// Windows has no mode bits, and root reads everything
test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a file or folder that cannot be read does not stop the snapshot, and still counts as there',
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
    fs.writeFileSync(path.join(root, 'a.js'), 'a');
    fs.writeFileSync(path.join(root, 'secret'), 's', { mode: 0 });
    fs.mkdirSync(path.join(root, 'locked'), { mode: 0 });
    fs.symlinkSync(path.join(root, 'nowhere'), path.join(root, 'broken'));
    const files = new DiskFiles();
    const snap = files.snapshot(root);
    expect(Object.keys(snap).sort()).toEqual(['a.js', 'secret']);
    expect(files.hashes(root, [path.join(root, 'secret')])).toEqual({ secret: snap.secret });
    fs.chmodSync(path.join(root, 'locked'), 0o700);
  },
);

test('a path under what is now a file is not there', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
  fs.writeFileSync(path.join(root, 'a'), 'x');
  expect(new DiskFiles().hashes(root, [path.join(root, 'a', 'b.txt')])).toEqual({});
});

test('a project folder that is gone is an error, not a project with every file deleted', () => {
  expect(() => new DiskFiles().snapshot(path.join(os.tmpdir(), 'crew-files-gone'))).toThrow();
});
