import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { DiskFiles } from '../../../src/backend/adapters/files/files';

afterEach(() => vi.restoreAllMocks());

test('a snapshot hashes the files a task may edit, leaving out tool folders and very large files', async () => {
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
  const snap = await files.snapshot(root);
  expect(Object.keys(snap)).toEqual(['src/a.js']);
  // A folder's hashes are keyed from the root, and a path not there yet is left out
  expect(await files.hashes(root, [path.join(root, 'src'), path.join(root, 'gone.js')])).toEqual(snap);
  // A file not made yet still resolves through the real path of the folder it will go in
  expect(files.realPath(path.join(root, 'src', 'new.js'))).toBe(
    path.join(fs.realpathSync.native(root), 'src', 'new.js'),
  );
  expect([files.readText(path.join(root, 'none.md')), files.listFiles(path.join(root, 'none'))]).toEqual(['', []]);
});

// Windows has no mode bits, and root reads everything
test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a file or folder that cannot be read does not stop the snapshot, and still counts as there',
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
    fs.writeFileSync(path.join(root, 'a.js'), 'a');
    fs.writeFileSync(path.join(root, 'secret'), 's', { mode: 0 });
    fs.mkdirSync(path.join(root, 'locked'), { mode: 0 });
    fs.symlinkSync(path.join(root, 'nowhere'), path.join(root, 'broken'));
    const files = new DiskFiles();
    const snap = await files.snapshot(root);
    expect(Object.keys(snap).sort()).toEqual(['a.js', 'secret']);
    expect(await files.hashes(root, [path.join(root, 'secret')])).toEqual({ secret: snap.secret });
    fs.chmodSync(path.join(root, 'locked'), 0o700);
  },
);

test('a path under what is now a file is not there', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
  fs.writeFileSync(path.join(root, 'a'), 'x');
  expect(await new DiskFiles().hashes(root, [path.join(root, 'a', 'b.txt')])).toEqual({});
});

test('a project folder that is gone is an error, not a project with every file deleted', async () => {
  await expect(new DiskFiles().snapshot(path.join(os.tmpdir(), 'crew-files-gone'))).rejects.toThrow('ENOENT');
});

// Files made in a test count as made some time ago, so their hashes are remembered
const later = () => {
  const real = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => real() + 60_000);
};

test('a snapshot taken again reads only what moved, and is the one reading everything would give', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
  const at = (file: string) => path.join(root, file);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), text);
  };
  for (const name of ['same', 'resized', 'rewritten', 'renamed', 'replaced', 'gone']) write(`src/${name}.js`, name);
  write('node_modules/x/index.js', 'x');
  if (process.platform !== 'win32') fs.symlinkSync(at('src/same.js'), at('link.js'));
  if (process.platform !== 'win32') fs.symlinkSync(at('src'), at('linked'));
  const read = vi.spyOn(crypto, 'hash');
  later();
  const files = new DiskFiles();
  const first = await files.snapshot(root);
  expect(Object.keys(first)).toHaveLength(6);
  expect(read).toHaveBeenCalledTimes(6);
  expect(await files.snapshot(root)).toEqual(first);
  expect(read).toHaveBeenCalledTimes(6);

  const old = fs.statSync(at('src/replaced.js'));
  write('src/resized.js', 'longer than it was');
  write('src/rewritten.js', 'REWRITTEN');
  fs.renameSync(at('src/renamed.js'), at('src/moved.js'));
  // Another file put in its place, of the same size and with the time the first one had
  write('other', 'REPLACED');
  fs.utimesSync(at('other'), old.atime, old.mtime);
  fs.renameSync(at('other'), at('src/replaced.js'));
  fs.rmSync(at('src/gone.js'));
  write('src/new.js', 'new');
  read.mockClear();
  const again = await files.snapshot(root);
  expect(read).toHaveBeenCalledTimes(5);
  const sha1 = (text: string) => crypto.createHash('sha1').update(text).digest('hex');
  expect(again).toEqual({
    'src/same.js': sha1('same'),
    'src/resized.js': sha1('longer than it was'),
    'src/rewritten.js': sha1('REWRITTEN'),
    'src/moved.js': sha1('renamed'),
    'src/replaced.js': sha1('REPLACED'),
    'src/new.js': sha1('new'),
  });

  // What a write is about to land on is always read, and a project taken away is remembered no more
  read.mockClear();
  await files.hashes(root, [at('src')]);
  expect(read).toHaveBeenCalledTimes(6);
  files.forget(root);
  await files.snapshot(root);
  expect(read).toHaveBeenCalledTimes(12);
});

test('a file changed a moment ago is read again, since a second write may leave the same times', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
  fs.writeFileSync(path.join(root, 'a.js'), 'a');
  const read = vi.spyOn(crypto, 'hash');
  const files = new DiskFiles();
  await files.snapshot(root);
  await files.snapshot(root);
  expect(read).toHaveBeenCalledTimes(2);
});

test('only the projects used last are remembered', async () => {
  const roots = Array.from({ length: 6 }, () => fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-')));
  for (const root of roots) fs.writeFileSync(path.join(root, 'a.js'), root);
  later();
  const files = new DiskFiles();
  for (const root of roots) await files.snapshot(root);
  const read = vi.spyOn(crypto, 'hash');
  await files.snapshot(roots[5]);
  expect(read).toHaveBeenCalledTimes(0);
  await files.snapshot(roots[0]);
  expect(read).toHaveBeenCalledTimes(1);
});

test('everything else goes on while a big project is read', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-files-'));
  for (let i = 0; i < 1500; i++) fs.writeFileSync(path.join(root, `${i}.js`), 'x'.repeat(3000));
  let turns = 0;
  const other = setInterval(() => turns++, 1);
  await new DiskFiles().snapshot(root);
  clearInterval(other);
  expect(turns).toBeGreaterThan(3);
  // Making the files alone takes seconds on GitHub's Windows computers
}, 30_000);
