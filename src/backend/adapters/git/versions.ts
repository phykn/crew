import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Versions } from '../../app/ports';
import type { FileCount, FileDiff } from '../../domain/records';

// A task's own commits live under its own refs, so the user's branch, HEAD, index, and hooks never see them
const taskRef = (taskId: number, name: string) => `refs/crew/task-${taskId}/${name}`;
const IDENTITY = {
  GIT_AUTHOR_NAME: 'crew',
  GIT_AUTHOR_EMAIL: 'crew@localhost',
  GIT_COMMITTER_NAME: 'crew',
  GIT_COMMITTER_EMAIL: 'crew@localhost',
};

const run = promisify(execFile);

// The names kept for each task
type Refs = Map<number, Set<string>>;

// A folder outside any repository is told by its own .git, since starting git just to hear so takes a second on Windows
function inRepository(dir: string) {
  if (process.env.GIT_DIR) return true;
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return true;
    if (path.dirname(at) === at) return false;
  }
}

// Never blocks the main process: each call is a process, which takes a noticeable moment on Windows
async function git(dir: string, args: string[], env: Record<string, string> = {}) {
  if (!inRepository(dir)) throw new Error(`${dir} is not in a git repository`);
  const { stdout } = await run('git', args, {
    cwd: dir,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

// A file's mode and blob in one of the task's commits; null when it has none
async function entry(dir: string, ref: string, file: string) {
  const line = (await git(dir, ['ls-tree', ref, '--', `./${file}`])).trim();
  const [mode, , sha] = line.split(/\s+/);
  return line ? { mode, sha } : null;
}

// Puts each file back as from holds it, if it still reads as to holds it; one changed since, or a link, is left as it is
async function restore(dir: string, from: string, to: string, files: string[]) {
  const restored: string[] = [];
  const kept: string[] = [];
  for (const file of files) {
    // A file that cannot be read back, such as one that is now a folder, is left and named
    try {
      if (await restoreOne(path.resolve(dir), from, to, file)) restored.push(file);
    } catch {
      kept.push(file);
    }
  }
  return { restored, kept };
}

// true once the file is back, false when it already was; throws to leave it
async function restoreOne(dir: string, from: string, to: string, file: string) {
  const at = path.join(dir, file);
  const stat = fs.lstatSync(at, { throwIfNoEntry: false });
  const now = stat ? (await git(dir, ['hash-object', '--', file])).trim() : null;
  const [then, was] = await Promise.all([entry(dir, to, file), entry(dir, from, file)]);
  // Already as it began, as after an earlier undo
  if (now === (was?.sha ?? null)) return false;
  if (stat?.isSymbolicLink() || was?.mode === '120000' || now !== (then?.sha ?? null))
    throw new Error(`${file} changed since the task`);
  if (was) {
    // Read through the repository's filters, as a checkout would write it
    const { stdout } = await run('git', ['cat-file', '--filters', `${from}:./${file}`], {
      cwd: dir,
      encoding: 'buffer',
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
    });
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, stat ? endingsOf(fs.readFileSync(at), stdout) : stdout);
    if (was.mode === '100755') fs.chmodSync(at, 0o755);
  } else {
    fs.rmSync(at, { force: true });
    // Folders the task made for the file go with it
    for (let up = path.dirname(at); up !== dir && fs.readdirSync(up).length === 0; up = path.dirname(up))
      fs.rmdirSync(up);
  }
  return true;
}

// A conversion such as core.autocrlf forgets the file's own line endings, so they follow the file as the task left it
function endingsOf(now: Buffer, text: Buffer) {
  if (text.includes(0) || now.includes(0)) return text;
  const crlf = (b: Buffer) => b.includes('\r\n');
  if (crlf(now) === crlf(text) || !now.includes('\n')) return text;
  const lf = text.toString('utf8').replace(/\r\n/g, '\n');
  return Buffer.from(crlf(now) ? lf.replace(/\n/g, '\r\n') : lf, 'utf8');
}

// Commits the project folder as it is now, uncommitted work included, under ref; false when the folder is not in a git repository
async function mark(dir: string, ref: string) {
  try {
    const [inside, indexPath] = (await git(dir, ['rev-parse', '--is-inside-work-tree', '--git-path', 'index']))
      .trim()
      .split(/\r?\n/);
    if (inside !== 'true') return false;
    // A copy of the user's index keeps their staged files untouched and lets git skip rehashing unchanged files
    const index = path.join(os.tmpdir(), `crew-index-${process.pid}-${crypto.randomUUID()}`);
    const real = path.resolve(dir, indexPath);
    if (fs.existsSync(real)) {
      fs.copyFileSync(real, index);
      // git rehashes a file no older than the index; a copy with a later time would hide an edit made just after an add
      const { atime, mtime } = fs.statSync(real);
      fs.utimesSync(index, atime, mtime);
    }
    try {
      const env = { ...IDENTITY, GIT_INDEX_FILE: index };
      await git(dir, ['add', '-A', '--', '.'], env);
      const tree = (await git(dir, ['write-tree'], env)).trim();
      const commit = (await git(dir, ['commit-tree', tree, '-m', ref], env)).trim();
      await git(dir, ['update-ref', ref, commit]);
    } finally {
      fs.rmSync(index, { force: true });
    }
    return true;
  } catch {
    return false;
  }
}

// Every task's kept refs, by their last part (base, version-N), in one listing
async function listRefs(dir: string) {
  const kept: Refs = new Map();
  const out = await git(dir, ['for-each-ref', '--format=%(refname)', 'refs/crew/']);
  for (const [, id, name] of out.matchAll(/^refs\/crew\/task-(\d+)\/(.+?)\r?$/gm)) addRef(kept, Number(id), name);
  return kept;
}

function addRef(refs: Refs, taskId: number, name: string) {
  refs.set(taskId, (refs.get(taskId) ?? new Set()).add(name));
}

// Names as they are, never as patterns: a folder called [id] would match others too
const LITERAL = '--literal-pathspecs';

// How much each of these files changed between two commits, in one process however many there are
async function count(dir: string, from: string, to: string, files: string[]): Promise<FileCount[]> {
  if (!files.length) return [];
  // Windows takes no longer command line, so past it git counts everything and the rest is left out here
  const named = files.join('\0').length < 20_000 ? files : ['.'];
  const text = await git(dir, [
    LITERAL,
    'diff',
    '--raw',
    '--numstat',
    '-z',
    '--no-ext-diff',
    '--no-renames',
    '--relative',
    from,
    to,
    '--',
    ...named,
  ]);
  const wanted = new Set(files);
  const status = new Map<string, FileCount['status']>();
  const out: FileCount[] = [];
  const parts = text.split('\0');
  for (let n = 0; n < parts.length; n++) {
    // The status lines come first, each with its file in the part after it
    if (parts[n].startsWith(':')) {
      const letter = parts[n].at(-1);
      status.set(parts[++n], letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : 'changed');
      continue;
    }
    const [, added, removed, file] = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(parts[n]) ?? [];
    if (!file || !wanted.has(file)) continue;
    const binary = added === '-';
    out.push({
      file,
      status: status.get(file) ?? 'changed',
      binary,
      added: Number(added) || 0,
      removed: Number(removed) || 0,
    });
  }
  return out;
}

// A longer line, as in a minified file, is cut, since laying one out can hold the window for seconds
const LONG_LINE = 2000;

// The changes between two commits in these files, relative to the project folder
async function diff(dir: string, from: string, to: string, files: string[]): Promise<FileDiff[]> {
  if (!files.length) return [];
  const text = await git(dir, [
    LITERAL,
    '-c',
    'core.quotePath=false',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-renames',
    '--relative',
    '-U3',
    from,
    to,
    '--',
    ...files,
  ]);
  const out: FileDiff[] = [];
  let cur: FileDiff | null = null;
  const add = (to: FileDiff, kind: 'add' | 'del' | 'same', text: string) => {
    if (text.length > LONG_LINE) to.cut = true;
    to.lines.push({ kind, text: text.length > LONG_LINE ? `${text.slice(0, LONG_LINE)}…` : text });
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = {
        file: line.replace(/^diff --git a\/(.*) b\/.*$/, '$1'),
        status: 'changed',
        binary: false,
        cut: false,
        lines: [],
      };
      out.push(cur);
    } else if (!cur) continue;
    else if (line.startsWith('new file mode')) cur.status = 'added';
    else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (line.startsWith('Binary files')) cur.binary = true;
    // Only before the first hunk: past it, `--- x` is a removed line that itself starts with `-- `
    else if (!cur.lines.length && /^(\+\+\+|---|index) /.test(line)) continue;
    // Past this a file's diff is cut, so one huge generated file cannot freeze the window
    else if (cur.lines.length >= 3000) cur.cut = true;
    else if (line.startsWith('@@')) cur.lines.push({ kind: 'hunk', text: line });
    else if (line.startsWith('+')) add(cur, 'add', line.slice(1));
    else if (line.startsWith('-')) add(cur, 'del', line.slice(1));
    else if (line.startsWith(' ')) add(cur, 'same', line.slice(1));
  }
  return out;
}

// Each task's versions as commits in the project's own repository, kept under refs the user's branch never sees
export class GitVersions implements Versions {
  // Each folder's refs, listed once and then kept true here, since only the app writes them: the window asks after every
  // step of a task, and each listing starts a process
  private refs = new Map<string, Promise<Refs>>();

  private async read(dir: string): Promise<Refs> {
    if (!inRepository(dir)) return new Map();
    let refs = this.refs.get(dir);
    if (!refs) this.refs.set(dir, (refs = listRefs(dir)));
    return refs.catch(() => {
      if (this.refs.get(dir) === refs) this.refs.delete(dir);
      return new Map();
    });
  }

  async mark(dir: string, taskId: number, name: string) {
    const kept = await mark(dir, taskRef(taskId, name));
    if (kept && this.refs.has(dir)) addRef(await this.read(dir), taskId, name);
    return kept;
  }

  async kept(dir: string, taskIds: number[]) {
    const refs = await this.read(dir);
    return new Map(taskIds.map((id) => [id, [...(refs.get(id) ?? [])]]));
  }

  async diff(dir: string, taskId: number, from: string, to: string, files: string[]) {
    try {
      return await diff(dir, taskRef(taskId, from), taskRef(taskId, to), files);
    } catch (err) {
      // The refs may have been removed by hand
      this.refs.delete(dir);
      throw err;
    }
  }

  async count(dir: string, taskId: number, from: string, to: string, files: string[]) {
    try {
      return await count(dir, taskRef(taskId, from), taskRef(taskId, to), files);
    } catch (err) {
      this.refs.delete(dir);
      throw err;
    }
  }

  async restore(dir: string, taskId: number, from: string, to: string, files: string[]) {
    const out = await restore(dir, taskRef(taskId, from), taskRef(taskId, to), files);
    if (out.kept.length) this.refs.delete(dir);
    return out;
  }

  // The commit the project's branch stands on; null outside a repository or before its first commit
  async head(dir: string) {
    try {
      return (await git(dir, ['rev-parse', 'HEAD'])).trim() || null;
    } catch {
      return null;
    }
  }

  // Drops the commits kept for these tasks, once the tasks themselves are gone
  async forget(dir: string, taskIds: number[]) {
    for (const [id, names] of await this.kept(dir, taskIds))
      for (const name of names) await git(dir, ['update-ref', '-d', taskRef(id, name)]).catch(() => '');
    // Listed again when next asked, so a project taken away leaves nothing here
    this.refs.delete(dir);
  }
}
