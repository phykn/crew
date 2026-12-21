import path from 'node:path';
import type { Snapshot } from '../domain/records';
import type { Files } from './ports';
import { inside } from '../domain/policy';

type Waiter = { taskId: number; paths: string[]; resolve: (got: 'ok' | 'deadlock' | 'cancelled') => void };

// Write reservations by real path, one holder per task: overlapping writes go in turn, the rest run side by side
export class Locks {
  held = new Map<number, Set<string>>();
  waiting: Waiter[] = [];
  // What each task last saw of the files it reserves, to catch a change made by someone else while it waited
  seen = new Map<number, Snapshot>();
  // Every path a task has reserved, kept after release: its writes, told apart from changes by anyone else
  touched = new Map<number, Set<string>>();

  constructor(
    private root: string,
    private files: Files,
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
    this.release(taskId);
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
  stale(taskId: number, base: Snapshot, paths: string[], own: string[]) {
    const seen = { ...base, ...this.seen.get(taskId) };
    const now = this.hashes(paths);
    const keys = new Set([
      ...Object.keys(now),
      ...Object.keys(seen).filter((k) => paths.some((p) => overlaps(path.join(this.root, k), p))),
    ]);
    this.seen.set(taskId, { ...this.seen.get(taskId), ...now });
    return [...keys].filter((k) => seen[k] !== now[k] && !own.some((o) => overlaps(path.join(this.root, k), o)));
  }

  // Called once the task's last run has really ended; what it left becomes what the task has seen
  release(taskId: number) {
    this.cancel(taskId);
    const mine = this.held.get(taskId);
    if (!mine) return;
    this.seen.set(taskId, { ...this.seen.get(taskId), ...this.hashes([...mine]) });
    this.held.delete(taskId);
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

  hashes(paths: string[]): Snapshot {
    return this.files.hashes(this.root, paths);
  }
}

function overlaps(a: string, b: string) {
  return inside(a, b) || inside(b, a);
}
