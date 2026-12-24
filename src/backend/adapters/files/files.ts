import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as breathe } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Files } from '../../app/ports';
import type { Snapshot } from '../../domain/records';

// Folders no task edits by hand; hashing them would only slow every snapshot down
const SKIP = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'out',
  '.vite',
  // The crew's own memory, which is no task's change
  '.crew',
  '.next',
  'build',
]);

// What a file that cannot be read (no permission, or locked on Windows) hashes to: it is there, and nothing more is known
const UNREADABLE = 'unreadable';

// A file this large is data rather than work, and left out of a snapshot
const LARGE = 2_000_000;
// How long a walk goes on before everything else gets its turn, and how much it reads at once
const SLICE_MS = 8;
const BATCH = { files: 32, bytes: 16_000_000 };
// A second write this soon after the first may leave the same times, on a disk that keeps them coarsely
const SETTLED_MS = 2_000;
// How many projects' hashes are remembered, the longest unused going first
const REMEMBERED = 4;

// What a file's hash was, and the size, times, and inode it had then
type Known = Map<string, { stamp: string; hash: string }>;

const readFile = promisify(fs.readFile);

const isGone = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '');

// Other programs work in the folder too, so a file may go between being listed and being read; one bad file must not
// stop a task. Null for one that is gone
function tryRead<T>(read: () => T, blocked: T): T | null {
  try {
    return read();
  } catch (err) {
    return isGone(err) ? null : blocked;
  }
}

async function hashFile(file: string) {
  try {
    return crypto.hash('sha1', await readFile(file));
  } catch (err) {
    return isGone(err) ? null : UNREADABLE;
  }
}

// The hash of every file under a folder, in the order the disk lists them. Goes in short stretches, so nothing else in
// the process waits for a big project. A file whose stamp is in known is not read again, and fresh takes what to know next
async function walk(root: string, known?: Known, fresh?: Known): Promise<Snapshot> {
  const out: Snapshot = {};
  let from = performance.now();
  const pause = async () => {
    await breathe();
    from = performance.now();
  };
  let batch: { full: string; name: string; stamp: string | null }[] = [];
  let bytes = 0;
  const flush = async () => {
    const files = batch;
    batch = [];
    bytes = 0;
    const hashes = await Promise.all(files.map((f) => hashFile(f.full)));
    from = performance.now();
    files.forEach(({ name, stamp }, i) => {
      const hash = hashes[i];
      if (!hash) delete out[name];
      else {
        out[name] = hash;
        if (stamp && hash !== UNREADABLE) fresh?.set(name, { stamp, hash });
      }
    });
  };
  const list = (dir: string) => fs.readdirSync(dir, { withFileTypes: true });
  const visit = async (dir: string, prefix: string) => {
    // A project folder that is gone, such as on a drive pulled out, must not read as one with every file deleted
    for (const entry of dir === root ? list(dir) : (tryRead(() => list(dir), []) ?? [])) {
      if (SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const name = prefix + entry.name;
      if (entry.isDirectory()) await visit(full, `${name}/`);
      else if (entry.isFile()) {
        const now = Date.now();
        const stat = tryRead<fs.BigIntStats | 'blocked'>(() => fs.statSync(full, { bigint: true }), 'blocked');
        if (!stat || (stat !== 'blocked' && stat.size > LARGE)) continue;
        const settled = stat !== 'blocked' && Math.max(Number(stat.mtimeMs), Number(stat.ctimeMs)) < now - SETTLED_MS;
        const stamp = settled ? `${stat.size} ${stat.mtimeNs} ${stat.ctimeNs} ${stat.ino}` : null;
        const was = stamp ? known?.get(name) : undefined;
        if (was && was.stamp === stamp) {
          out[name] = was.hash;
          fresh?.set(name, was);
        } else {
          // Its place is taken now, so the order stays the disk's
          out[name] = '';
          batch.push({ full, name, stamp });
          bytes += stat === 'blocked' ? 0 : Number(stat.size);
          if (batch.length >= BATCH.files || bytes >= BATCH.bytes) await flush();
        }
      }
      if (performance.now() - from > SLICE_MS) await pause();
    }
  };
  await visit(root, '');
  await flush();
  // Whoever asked goes on to compare it, which in a big project is a stretch of its own
  await pause();
  return out;
}

// The project folder and the crew's output folders, read and written on the local disk
export class DiskFiles implements Files {
  // Each project's hashes by folder, the most lately used last
  private known = new Map<string, Known>();

  async snapshot(root: string): Promise<Snapshot> {
    const fresh: Known = new Map();
    const out = await walk(root, this.known.get(root), fresh);
    this.known.delete(root);
    this.known.set(root, fresh);
    for (const oldest of [...this.known.keys()].slice(0, -REMEMBERED)) this.known.delete(oldest);
    return out;
  }

  forget(root: string) {
    this.known.delete(root);
  }

  // Always read, never remembered: what a write is about to land on has to be known for sure
  async hashes(root: string, paths: string[]): Promise<Snapshot> {
    const out: Snapshot = {};
    for (const p of paths) {
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (tryRead(() => fs.statSync(p).isDirectory(), false)) {
        const inside = await walk(p).catch(() => ({}));
        for (const [k, v] of Object.entries(inside)) out[rel ? `${rel}/${k}` : k] = v;
      } else {
        const hash = await hashFile(p);
        if (hash) out[rel] = hash;
      }
    }
    return out;
  }

  realPath(p: string) {
    let dir = path.resolve(p);
    const rest: string[] = [];
    while (!fs.existsSync(dir) && path.dirname(dir) !== dir) {
      rest.unshift(path.basename(dir));
      dir = path.dirname(dir);
    }
    return path.join(fs.realpathSync.native(dir), ...rest);
  }

  ensureDir(dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  readText(file: string) {
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  }

  writeText(file: string, text: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  listFiles(dir: string) {
    return fs.existsSync(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isFile())
          .map((e) => e.name)
      : [];
  }

  remove(file: string) {
    fs.rmSync(file, { force: true });
  }
}
