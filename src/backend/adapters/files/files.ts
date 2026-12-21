import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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

// Other programs work in the folder too, so a file may go between being listed and being read; one bad file must not
// stop a task. Null for one that is gone
function tryRead<T>(read: () => T, blocked: T): T | null {
  try {
    return read();
  } catch (err) {
    return ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '') ? null : blocked;
  }
}

const hashFile = (file: string) =>
  tryRead(() => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex'), UNREADABLE);

// The project folder and the crew's output folders, read and written on the local disk
export class DiskFiles implements Files {
  snapshot(root: string): Snapshot {
    const out: Snapshot = {};
    const list = (dir: string) => fs.readdirSync(dir, { withFileTypes: true });
    const walk = (dir: string) => {
      // A project folder that is gone, such as on a drive pulled out, must not read as one with every file deleted
      for (const entry of dir === root ? list(dir) : (tryRead(() => list(dir), []) ?? [])) {
        if (SKIP.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && (tryRead(() => fs.statSync(full).size, 0) ?? Infinity) <= 2_000_000) {
          const hash = hashFile(full);
          if (hash) out[path.relative(root, full).split(path.sep).join('/')] = hash;
        }
      }
    };
    walk(root);
    return out;
  }

  hashes(root: string, paths: string[]): Snapshot {
    const out: Snapshot = {};
    for (const p of paths) {
      const rel = path.relative(root, p).split(path.sep).join('/');
      if (tryRead(() => fs.statSync(p).isDirectory(), false)) {
        for (const [k, v] of Object.entries(tryRead(() => this.snapshot(p), {}) ?? {}))
          out[rel ? `${rel}/${k}` : k] = v;
      } else {
        const hash = hashFile(p);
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
