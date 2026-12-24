import path from 'node:path';
import type { Snapshot } from '../domain/records';
import type { Files } from './ports';
import { inside } from '../domain/policy';

type Waiter = { taskId: number; paths: string[]; resolve: (got: 'ok' | 'deadlock' | 'cancelled') => void };

// Write reservations by real path, one holder per task: overlapping writes go in turn, the rest run side by side
export class Locks {
  held = new Map<number, Set<string>>();
  waiting: Waiter[] = [];
  // What each task last saw of the files it reserves, to catch a change made by someone else while it waited; only where
  // that is not how it found them
  seen = new Map<number, Snapshot>();
  // A task's checks go one at a time, so a write one of them lets through is never taken for someone else's by another
  private checks = new Map<number, Promise<unknown>>();
  // Every path a task has reserved, kept after release: its writes, told apart from changes by anyone else
  touched = new Map<number, Set<string>>();

  constructor(
    private root: string,
    private files: Files,
    // The project's files as a task found them
    private base: (taskId: number) => Snapshot,
  ) {}

  blockers(taskId: number, paths: string[]) {
    return [...this.held]
      .filter(([id, mine]) => id !== taskId && paths.some((p) => [...mine].some((q) => overlaps(p, q))))
      .map(([id]) => id);
  }

  // Resolves once the task holds every path; 'deadlock' when a holder it would wait for is itself waiting on this task, directly or through others, 'cancelled' when the task stopped while waiting
  async reserve(
    taskId: number,
    paths: string[],
    onWait: (holders: number[]) => void,
  ): Promise<'ok' | 'deadlock' | 'cancelled'> {
    const blockers = this.blockers(taskId, paths);
    if (blockers.length) {
      if (this.circular(taskId, paths)) return 'deadlock';
      onWait(blockers);
      // Whoever resolves the wait has already taken the paths for it, or dropped it
      return new Promise((resolve) => this.waiting.push({ taskId, paths, resolve }));
    }
    this.take(taskId, paths);
    this.untangle();
    return 'ok';
  }

  // Whether waiting for these paths comes back to the task: through the holders, and whoever each of them waits for in turn
  circular(taskId: number, paths: string[]) {
    const chain = new Set(this.blockers(taskId, paths));
    for (const id of chain)
      for (const w of this.waiting) if (w.taskId === id) for (const b of this.blockers(id, w.paths)) chain.add(b);
    return chain.has(taskId);
  }

  // A path just taken can close a ring among waits that were fine when they began; one of them gives way
  untangle() {
    for (let w; (w = this.waiting.find((x) => this.circular(x.taskId, x.paths))); ) {
      this.waiting = this.waiting.filter((x) => x !== w);
      w.resolve('deadlock');
    }
  }

  // A stopped task's waits end unanswered, so a path freed later is never handed to a run that is gone
  cancel(taskId: number) {
    for (const w of this.waiting.filter((w) => w.taskId === taskId)) w.resolve('cancelled');
    this.waiting = this.waiting.filter((w) => w.taskId !== taskId);
  }

  // A task whose record is gone keeps nothing here
  forget(taskId: number) {
    this.cancel(taskId);
    this.handOver(taskId);
    this.seen.delete(taskId);
    this.touched.delete(taskId);
  }

  take(taskId: number, paths: string[]) {
    for (const map of [this.held, this.touched]) map.set(taskId, new Set([...(map.get(taskId) ?? []), ...paths]));
  }

  // Whether a project file, relative to the root, lies under a path the task reserved
  wrote(taskId: number, file: string) {
    return [...(this.touched.get(taskId) ?? [])].some((p) => inside(path.join(this.root, file), p));
  }

  // Files under these paths that changed since the task last saw them; files under what it already holds are its own changes
  stale(taskId: number, paths: string[], own: string[]): Promise<string[]> {
    const before = this.checks.get(taskId) ?? Promise.resolve();
    const check = before.then(() => (paths.length ? this.check(taskId, paths, own) : []));
    const settled = check
      .catch(() => {})
      .finally(() => {
        if (this.checks.get(taskId) === settled) this.checks.delete(taskId);
      });
    this.checks.set(taskId, settled);
    return check;
  }

  private async check(taskId: number, paths: string[], own: string[]) {
    const base = this.base(taskId);
    const mine = this.seen.get(taskId) ?? {};
    const now = await this.files.hashes(this.root, paths);
    const covered = this.covers(paths);
    const keys = new Set(Object.keys(now));
    for (const seen of [base, mine]) for (const k of Object.keys(seen)) if (covered(k)) keys.add(k);
    this.remember(taskId, base, now);
    return [...keys].filter(
      (k) => (mine[k] ?? base[k]) !== now[k] && !own.some((o) => overlaps(path.join(this.root, k), o)),
    );
  }

  // Whether a project file lies under or over one of these paths, told from its name alone: a big project has many to tell
  private covers(paths: string[]) {
    const names = paths.map((p) => path.relative(this.root, p).split(path.sep).join('/'));
    return (file: string) => names.some((n) => n === '' || `${file}/`.startsWith(`${n}/`) || n.startsWith(`${file}/`));
  }

  // Called once the task's last run has really ended; what it left becomes what the task has seen, read while the paths
  // are still its own
  async release(taskId: number) {
    this.cancel(taskId);
    const mine = this.held.get(taskId);
    if (!mine) return;
    const now = await this.files.hashes(this.root, [...mine]);
    // Forgotten meanwhile
    if (!this.held.has(taskId)) return;
    this.remember(taskId, this.base(taskId), now);
    this.handOver(taskId);
  }

  // Only what differs from the start is kept, since a call that takes the whole project would keep every file's hash
  private remember(taskId: number, base: Snapshot, now: Snapshot) {
    const seen = { ...this.seen.get(taskId) };
    for (const [k, hash] of Object.entries(now))
      if (base[k] !== hash) seen[k] = hash;
      else delete seen[k];
    this.seen.set(taskId, seen);
  }

  // The paths go to whoever waited for them
  private handOver(taskId: number) {
    if (!this.held.delete(taskId)) return;
    const still = this.waiting;
    this.waiting = [];
    for (const w of still) {
      if (this.blockers(w.taskId, w.paths).length) this.waiting.push(w);
      else {
        this.take(w.taskId, w.paths);
        w.resolve('ok');
      }
    }
    this.untangle();
  }
}

function overlaps(a: string, b: string) {
  return inside(a, b) || inside(b, a);
}
