import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Chat } from './chat';
import {
  changedFiles,
  type Handback,
  type Member,
  NOT_HIRED,
  skipped,
  type Snapshot,
  type StepRun,
  type Task,
} from '../domain/records';
import { ancestors, problemText, Step, validateWorkflow, type Workflow } from '../domain/workflow';
import { checksOf, owedChecks } from '../domain/checks';
import {
  CODE_SCOPE,
  DRIVEN,
  ENDED,
  HALTED,
  HANDBACK_SCHEMA,
  lastDone,
  makers,
  planStep,
  nextStatus,
  HandbackShape,
  isReplan,
  REPLAN,
  RESTARTED,
  USER,
  satisfied,
  sentBack,
  stuck,
  type TaskEvent,
  track,
  type TrackStep,
  UNDECIDED,
  whyText,
} from '../domain/task';
import { REFUSE } from '../domain/answers';
import { failure, pauses } from '../domain/failure';
import { brief, notesText, report, retryText } from './briefs';
import type { Locks } from './locks';
import { ACTIVE, LED, type Say, baseKey } from '../../shared';
import type { Act } from '../domain/activity';

// Transient failures of one step are retried this many times
const RETRIES = 3;
// How many times the lead may send one task back before the user speaks again
const REDO = 2;
const STOPPED: Say = { code: 'stopped' };
const DONE: Say = { code: 'done' };
const HANDBACK_FORMAT = 'the result did not match the handback format';
const BAD_FORMAT: Say = { code: 'badFormat' };
const OVERLOADED: Say = { code: 'overloaded' };
const NO_RESULT: Say = { code: 'noResult' };

// A step as the lead gives it: who does what after which, and for a check, the step it may send back
export type LedStep = {
  id: string;
  member: string;
  label: string;
  does: string;
  after?: string[];
  checks?: string;
};
// What a task left behind, as the window shows it under its report
export type Reverted = { ok: true; restored: string[]; kept: string[] } | { ok: false; why: Say };
export type TaskResult = { taskId: number; versionId: number; files: string[]; kept: boolean; undone: boolean };
export type TaskProgress = {
  taskId: number;
  steps: TrackStep[];
  acts: { memberId: number; act: Act }[];
  // Why a failed or stopped task ended, as its last log line says it
  why: Say | null;
};

// A run's answer, taken or sent back with what to fix
type Accepted =
  | { problem: string; say?: Say; retry: string; hb?: Handback; missing?: string[] }
  | { hb: Handback; detail?: unknown };

export class Tasks {
  // Each task's current drive; a loop or a queued step from an earlier drive sees it is no longer current and ends
  driving = new Map<number, number>();
  drives = 0;
  // Each new task's starting commit, which its first step waits for so nothing is written before it is taken
  starting = new Map<number, Promise<unknown>>();
  // How long to wait before each retry of a failed run, so an overloaded server has time to recover
  retryWaits = [2_000, 10_000, 30_000];

  // How often the lead sent each task back since the user last spoke, so a report never sets off an endless round
  private redone = new Map<number, number>();

  constructor(public chat: Chat) {}

  // A task that runs one of the project's saved workflows
  start(sessionId: number, kind: string, title: string, request: string): Task {
    const { rules } = this.chat.workflows.current(this.chat.store.projectOf(sessionId).id, kind);
    return this.create(sessionId, kind, title, scoped(rules, request), rules);
  }

  // A task whose steps the lead chose for this request alone; a problem is told back instead
  lead(sessionId: number, title: string, request: string, steps: LedStep[]): Task | string {
    const w = this.workflowOf(this.chat.store.projectOf(sessionId).id, steps);
    return typeof w === 'string' ? w : this.create(sessionId, LED, title, scoped(w, request), w);
  }

  // A workflow made of the lead's steps alone, or why they cannot run
  workflowOf(projectId: number, steps: LedStep[]) {
    return this.withSteps(projectId, { kind: LED, label: '', use: '', steps: [] }, steps);
  }

  // A workflow with the lead's steps added, or why they cannot run
  withSteps(projectId: number, w: Workflow, steps: LedStep[]): Workflow | string {
    const able = this.workers(projectId);
    const added: Step[] = [];
    for (const s of steps) {
      const named = this.chat.members.find(projectId, s.member);
      const member = able.find((m) => m.id === named?.id);
      if (!member) return `${s.member} cannot take a step; the members who can: ${able.map((m) => m.key).join(', ')}`;
      const step = Step.safeParse({
        id: s.id,
        role: member.key,
        label: s.label,
        does: s.does,
        after: [...new Set([...(s.after ?? []), ...(s.checks ? [s.checks] : [])])],
        verdict: !!s.checks,
        rework: s.checks || undefined,
        requires: s.checks && member.key === 'tester' ? ['checks'] : [],
      });
      if (!step.success) return `step ${s.id}: ${step.error.issues.map((i) => i.message).join('; ')}`;
      added.push(step.data);
    }
    const whole = { ...w, steps: [...w.steps, ...added] };
    // Members let go since still hold steps already done, so only the new steps' members were looked at above
    const problems = validateWorkflow(whole, [...new Set(whole.steps.map((s) => s.role))]);
    if (problems.length) return problems.map(problemText).join('; ');
    // One task's writes never wait for each other, so two at once could overwrite one another
    const makes = whole.steps.filter((s) => !s.verdict && this.writes(this.chat.store.readMember(projectId, s.role)));
    for (const a of makes)
      for (const b of makes)
        if (a !== b && !ancestors(whole, a.id).includes(b.id) && !ancestors(whole, b.id).includes(a.id))
          return `${a.id} and ${b.id} both change project files at once; put one after the other, or open a task for each when they touch different files`;
    return whole;
  }

  private writes(member: Member) {
    return this.chat.members.settings(member).write === 'project';
  }

  create(sessionId: number, kind: string, title: string, request: string, workflow: Workflow): Task {
    const { store } = this.chat;
    const task = store.createTask({ sessionId, kind, title, request, workflow });
    this.begin(task);
    this.chat.emit('changed', { topic: 'tasks', sessionId: task.sessionId });
    void this.drive(task.id);
    return task;
  }

  // Keeps the project as the task finds it; the task's first run waits for this
  begin(task: Task) {
    const { store, files, versions } = this.chat;
    const folder = this.projectOf(task).path;
    // In a git repository the starting point is also kept as a commit, so each version's diff can be shown
    const marked = versions.mark(folder, task.id, 'base');
    const kept = files
      .snapshot(folder)
      .then((snap) => store.writeBaseline(task.id, snap))
      .finally(() => marked)
      .finally(() => this.starting.delete(task.id));
    // The run that waits for it says what went wrong
    kept.catch(() => {});
    this.starting.set(task.id, kept);
  }

  // Who does a step: the member it was handed to, or the one holding its role
  memberFor(task: Task, step: Step) {
    const { store } = this.chat;
    const id = store.assignee(task.id, step.id);
    return id ? store.readMemberById(id) : store.readMember(this.projectOf(task).id, step.role);
  }

  roleOf(task: Task, step: Step) {
    return this.chat.crew.defOf(this.memberFor(task, step)).role;
  }

  reassign(task: Task, fromRole: string, to: Member) {
    const steps = task.workflow.steps.filter((s) => this.roleOf(task, s) === fromRole);
    for (const s of steps) this.chat.store.assign(task.id, s.id, to.id);
    return steps.map((s) => s.label);
  }

  projectOf(task: Task) {
    return this.chat.store.projectOf(task.sessionId);
  }

  // A stopped task, or one a pause is ending, takes no new run, even one already waiting in a lane
  halted(taskId: number) {
    return this.pausing.has(taskId) || HALTED.includes(this.chat.store.readTask(taskId).status);
  }

  // More for a task: to the step named, the first of the steps added for it, its plan, or else every step that made the
  // result. A finished task opens again, and one at work redoes the step once its turn ends
  reopen(taskId: number, text: string, o: { step?: string; workflow?: Workflow; by?: 'user' | 'talk' } = {}) {
    // Who said it, where it was not the lead, for the task's own window
    const by = o.by && { by: o.by };
    const { store } = this.chat;
    const task = store.readTask(taskId);
    if (this.reverting.has(taskId)) return false;
    const working = ACTIVE.includes(task.status);
    if (working)
      store.writeTaskStatus(taskId, task.status, task.stage, { code: 'task.more', title: task.title, text, ...by });
    // A stopped or failed task goes on from where it was, with the words
    else if (
      !this.move(taskId, task.status === 'done' ? 'REOPEN' : 'RESUME', '', {
        code: 'task.reopen',
        title: task.title,
        text,
        ...by,
      })
    )
      return false;
    store.appendRequest(taskId, text);
    const w = o.workflow ?? task.workflow;
    if (o.workflow) store.writeTaskWorkflow(taskId, w);
    const plan = planStep(w);
    const named = o.step ?? w.steps[o.workflow ? task.workflow.steps.length : -1]?.id;
    const targets = named ? w.steps.filter((s) => s.id === named) : plan ? [plan] : makers(w);
    for (const s of targets) store.addUserRework(taskId, this.memberFor(task, s).id, s.id, text);
    if (!working) {
      this.rehire(task);
      void this.drive(taskId, true);
    }
    return true;
  }

  // The same asked by the lead: its steps checked first, and refused once it has sent the task back enough on its own
  leadReopens(task: Task, text: string, o: { step?: string; steps?: LedStep[] }): string | null {
    const n = this.redone.get(task.id) ?? 0;
    if (n >= REDO)
      return 'it was sent back twice since the user last spoke; report how it stands and let the user decide';
    if (o.step && !task.workflow.steps.some((s) => s.id === o.step))
      return `it has no step ${o.step}; its steps: ${task.workflow.steps.map((s) => s.id).join(', ')}`;
    const workflow = o.steps?.length ? this.withSteps(this.projectOf(task).id, task.workflow, o.steps) : undefined;
    if (typeof workflow === 'string') return workflow;
    if (!this.reopen(task.id, text, { step: o.step, workflow })) return `it cannot be reopened now (${task.status})`;
    this.redone.set(task.id, n + 1);
    return null;
  }

  // The user spoke, so the lead may act on their words again
  heard(sessionId: number) {
    for (const t of this.chat.store.listTasks(sessionId)) this.redone.delete(t.id);
  }

  // Stops one task only: its running members are interrupted and its open cards refused; other tasks go on
  stop(taskId: number) {
    const { store } = this.chat;
    const task = store.readTask(taskId);
    if (!this.move(taskId, 'STOP', '', { code: 'task.stopRequest', title: task.title })) return false;
    this.cut(task);
    // A task with nothing running reaches stopped at once; otherwise drive does when its runs end
    if (!this.chat.runs.ofTask(taskId).length)
      this.move(taskId, 'STOPPED', '', { code: 'task.stopped', title: task.title });
    return true;
  }

  // Ends what a task has running or waiting, so its drive can settle
  private cut(task: Task) {
    const { store, runs, questions } = this.chat;
    for (const run of runs.ofTask(task.id)) void run.stop();
    // A write waiting its turn is answered now, so the stopped run can end
    runs.locksOf(this.projectOf(task)).cancel(task.id);
    // An approval is refused; the conductor's own question, which has no refuse, is closed
    for (const id of store.openQuestionIds(task.sessionId, task.id))
      if (store.readQuestion(id).kind === 'approval') questions.answer(id, REFUSE);
      else questions.cancel(id);
    this.resting.get(task.id)?.abort();
  }

  // Tasks one step has met a limit or a dead connection in: the steps beside it would only meet the same
  private pausing = new Set<number>();
  // The wait before a retry, which a cut ends early
  private resting = new Map<number, AbortController>();

  private rest(taskId: number, ms: number) {
    const wake = this.resting.get(taskId) ?? new AbortController();
    this.resting.set(taskId, wake);
    return delay(ms, undefined, { signal: wake.signal })
      .catch(() => undefined)
      .finally(() => {
        if (wake.signal.aborted) this.resting.delete(taskId);
      });
  }

  // A deleted session's task: stopped, and its drive ends without touching the record that is gone
  drop(taskId: number) {
    this.dropping.add(taskId);
    this.stop(taskId);
    this.driving.delete(taskId);
    this.dropping.delete(taskId);
    this.chat.runs.locksOf(this.projectOf(this.chat.store.readTask(taskId))).forget(taskId);
  }

  // Continues a stopped or failed task from the steps it has not finished
  resume(taskId: number) {
    const task = this.chat.store.readTask(taskId);
    if (this.reverting.has(taskId)) return false;
    if (!this.move(taskId, 'RESUME', '', { code: 'task.resume', title: task.title })) return false;
    this.rehire(task);
    void this.drive(taskId, true);
    return true;
  }

  move(taskId: number, type: TaskEvent['type'], stage: string, say: Say) {
    const { store } = this.chat;
    const task = store.readTask(taskId);
    const next = nextStatus(task.status, type);
    if (!next) return false;
    store.writeTaskStatus(taskId, next, stage, say);
    this.chat.emit('changed', { topic: 'tasks', sessionId: task.sessionId });
    if ((next === 'stopped' || next === 'failed') && !this.dropping.has(taskId)) {
      const locks = this.chat.runs.locksOf(this.projectOf(task));
      this.closing.set(
        taskId,
        this.close(task, locks)
          .catch(() => {})
          // Its files stay its own until the version is kept, so no other task's write gets into it
          .then(() => this.free(taskId, locks))
          .finally(() => this.closing.delete(taskId)),
      );
    }
    return true;
  }

  closing = new Map<number, Promise<void>>();
  // A deleted session's tasks keep no last version, whose refs would outlive the session
  dropping = new Set<number>();
  // A closing version was never handed back, so a redo that only matches it still made a change
  closed = new Set<number>();

  // What a task's cut runs wrote after its last handback becomes one last version, so an undo reaches it
  async close(task: Task, locks: Locks) {
    const { store, files } = this.chat;
    const project = this.projectOf(task);
    await this.starting.get(task.id);
    if (!locks.touched.get(task.id)?.size && !store.latestVersion(task.id)) return;
    const snap = await files.snapshot(project.path);
    const last = store.latestVersion(task.id);
    // Only files under paths it reserved are its own; with none kept, as after a restart, the user's edits look the same
    const own = changedFiles(store.readBaseline(task.id), snap).filter(
      (f) => locks.wrote(task.id, f) || last?.files.includes(f),
    );
    const before = last ? store.versionSnapshot(last.id) : {};
    const same =
      own.length === (last?.files.length ?? 0) && own.every((f) => last?.files.includes(f) && before[f] === snap[f]);
    if (!own.length || same) return;
    const version = store.addVersion(task.id, own, snap);
    this.closed.add(version);
    await this.chat.versions.mark(project.path, task.id, `version-${version}`);
    this.chat.emit('changed', { topic: 'tasks', sessionId: task.sessionId });
  }

  async drive(taskId: number, resumed = false) {
    const { store } = this.chat;
    const first = store.readTask(taskId);
    const locks = this.chat.runs.locksOf(this.projectOf(first));
    const drive = ++this.drives;
    this.driving.set(taskId, drive);
    // A drive this one replaces may have been ending on a pause of its own
    this.pausing.delete(taskId);
    this.resting.delete(taskId);
    const current = () => this.driving.get(taskId) === drive;
    if (!resumed) this.move(taskId, 'START', '', { code: 'task.start', title: first.title });
    // A resumed task's last version is taken before its first run writes again
    const closing = this.closing.get(taskId);
    if (closing) await closing;
    // Cut by a restart before its start was kept, so nothing has been written yet
    if (resumed && !this.starting.has(taskId) && !store.hasBaseline(taskId)) this.begin(first);
    try {
      await this.steps(taskId, current);
    } catch (err) {
      // Nothing waits on a drive, so an error here would leave the task at work forever with no word to the user
      if (!current()) return;
      const task = store.readTask(taskId);
      if (task.status === 'stopping') this.move(taskId, 'STOPPED', '', { code: 'task.stopped', title: task.title });
      else this.fail(task, { code: 'judged', text: err instanceof Error ? err.message : String(err) });
    } finally {
      if (current()) {
        this.driving.delete(taskId);
        this.pausing.delete(taskId);
        this.resting.delete(taskId);
      }
      // One that closes frees its files itself, and an undo already under way holds them again
      if (!this.closing.has(taskId) && !this.reverting.has(taskId)) await this.free(taskId, locks);
    }
  }

  // Once the task's last run has really ended, nothing it started can still be writing; a step beside it may still be
  async free(taskId: number, locks: Locks) {
    if (!this.chat.runs.ofTask(taskId).length) await locks.release(taskId);
  }

  async steps(taskId: number, current: () => boolean) {
    const { store } = this.chat;
    while (current()) {
      const task = store.readTask(taskId);
      if (task.status === 'stopping')
        return this.move(taskId, 'STOPPED', '', { code: 'task.stopped', title: task.title });
      if (!DRIVEN.includes(task.status)) return;
      // One an older version left before its way was decided goes the full way for code, whose plan sorts it out
      if (task.kind === UNDECIDED) {
        const { rules } = this.chat.workflows.current(this.projectOf(task).id, 'code');
        store.settleTask(taskId, rules.kind, scoped(rules, task.request), rules);
        continue;
      }
      const w = task.workflow;
      const runs = store.listStepRuns(taskId);
      const holds = (id: string) => satisfied(w, runs, id);
      if (w.steps.every((s) => holds(s.id))) {
        const owed = this.owed(task, runs);
        if (!owed.length) return this.finish(task);
        // Nobody can leave a change unchecked: the app adds what is missing and the task goes on
        store.writeTaskWorkflow(taskId, { ...w, steps: [...w.steps, ...owed] });
        continue;
      }
      // What went before a re-plan or the user's new words counts no more, so the loop counts start over
      const since = runs.findLast((r) => r.stepId === USER)?.id ?? 0;
      const stuckWhy = stuck(
        w,
        runs.filter((r) => r.id > since),
        store.latestVersion(taskId)?.id ?? null,
      );
      if (stuckWhy) {
        if (!this.replan(task, runs, stuckWhy)) return this.fail(task, stuckWhy);
        continue;
      }
      const ready = w.steps.filter((s) => !holds(s.id) && s.after.every(holds));
      const fixing = ready.some((s) => lastDone(runs, s.id) && sentBack(w, runs, s.id, lastDone(runs, s.id)!.id));
      const stage = ready.map((s) => s.label).join(', ');
      this.move(taskId, fixing ? 'REWORK' : ready.every((s) => s.verdict) ? 'REVIEW' : 'WORK', stage, {
        code: 'task.stage',
        stage,
      });
      // A member already at work in this session, or given another step of this round, works through a copy
      const taken = new Set<number>();
      for (const s of ready) {
        const m = this.memberFor(task, s);
        taken.add(taken.has(m.id) || this.chat.runs.busy(m.id, task.sessionId) ? this.copy(task, s, m).id : m.id);
      }
      const results = await Promise.all(
        ready.map(async (s) => {
          const r = await this.runStep(task, s, current);
          if (pauses(r) && current()) {
            this.pausing.add(taskId);
            this.cut(task);
          }
          return r;
        }),
      );
      if (!current()) return;
      this.pausing.delete(taskId);
      const now = store.readTask(taskId);
      if (now.status === 'stopping') continue;
      // Nothing is wrong with the work when a limit or the connection is in the way, so the task can go on later
      const wall = results.find(pauses);
      if (wall) return this.pause(now, wall);
      const broken = results.find((r) => r !== DONE);
      if (broken) return this.fail(now, broken);
    }
  }

  async runStep(task: Task, step: Step, current: () => boolean): Promise<Say> {
    const { store } = this.chat;
    const locks = this.chat.runs.locksOf(this.projectOf(task));
    const member = this.memberFor(task, step);
    const role = baseKey(member.key);
    // A member let go takes no new step; the interpreter hears of it and can hand the step to someone else
    const absent: Say = { code: 'absent', role, step: step.label };
    if (member.status !== 'hired' || member.leaving) return absent;
    // Built when the run leaves the member's lane, so it reads the request and the session as they are then
    let retry: string | null = null;
    const prompt = (resumes: boolean) => (resumes && retry ? retry : brief(this, store.readTask(task.id), step));
    const log = (say: Say, detail: unknown = null) =>
      store.addEvent({
        sessionId: task.sessionId,
        taskId: task.id,
        memberId: member.id,
        kind: 'step',
        say,
        detail: detail ? JSON.stringify(detail) : null,
      });
    // Retries stay out of the log until the last one fails; that one line carries every error
    const errors: string[] = [];
    let last: Say | string = '';
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      // A task stopped or resumed while this one waited to retry is no longer this loop's
      if (!current() || this.halted(task.id)) return STOPPED;
      const runId = store.startStepRun(task.id, step.id, member.id, store.latestVersion(task.id)?.id ?? null);
      this.chat.emit('changed', { topic: 'tasks', sessionId: task.sessionId });
      await this.starting.get(task.id);
      const out = await this.chat.tools
        .member(task, step, member)
        .then((crew) =>
          this.chat.runs.run(member, task.sessionId, task.id, prompt, {
            schema: HANDBACK_SCHEMA,
            mcpServers: { crew },
            alive: () => current() && !this.halted(task.id),
          }),
        )
        .catch((err: unknown) => skipped('failed', err instanceof Error ? err.message : String(err)));
      if (!current()) {
        store.finishStepRun(runId, 'stopped', null, 'stopped');
        return STOPPED;
      }
      if (out.error === NOT_HIRED) {
        store.finishStepRun(runId, 'stopped', null, out.error);
        return absent;
      }
      const wall = failure(out);
      if (out.status === 'stopped' || pauses(wall)) {
        store.finishStepRun(runId, 'stopped', null, out.error ?? out.status);
        return out.status === 'stopped' ? STOPPED : wall;
      }
      if (out.status !== 'done') {
        const why = (out.error ?? whyText(NO_RESULT)).slice(0, 400);
        store.finishStepRun(runId, 'failed', null, why);
        errors.push(why);
        last = out.cause ? OVERLOADED : out.error ? why : NO_RESULT;
        // A run that failed, rather than one that answered in the wrong shape, may have met a passing fault
        if (attempt < RETRIES) {
          await this.free(task.id, locks);
          await this.rest(task.id, this.retryWaits[attempt]);
        }
        continue;
      }
      const got = await this.acceptHandback(task, step, member, out.structured);
      // What it made is kept, so the next task may write there; a task being stopped frees them once it has closed
      if (!this.halted(task.id)) await this.free(task.id, locks);
      if ('problem' in got) {
        store.finishStepRun(runId, 'failed', got.hb ?? null, got.problem);
        errors.push(got.problem.slice(0, 400));
        last = got.say ?? errors.at(-1)!;
        if (got.missing)
          log({ code: 'step.incomplete', role, step: step.label, missing: got.missing }, { missing: got.missing });
        retry = got.retry;
        continue;
      }
      store.finishStepRun(runId, 'done', got.hb);
      log(
        { code: 'step.done', role, step: step.label, verdict: got.hb.verdict ?? null, summary: got.hb.summary },
        got.detail ?? got.hb,
      );
      this.chat.emit('changed', { topic: 'tasks', sessionId: task.sessionId });
      return DONE;
    }
    log({ code: 'step.failed', role, step: step.label, n: RETRIES }, { errors });
    return { code: 'retries', step: step.label, n: RETRIES, error: last };
  }

  async acceptHandback(task: Task, step: Step, member: Member, structured: unknown): Promise<Accepted> {
    const { store } = this.chat;
    const project = this.projectOf(task);
    const parsed = HandbackShape.safeParse(structured);
    // An answer in the wrong shape means the session holds the brief, so the retry says only what went wrong
    if (!parsed.success)
      return {
        problem: HANDBACK_FORMAT,
        say: BAD_FORMAT,
        retry: retryText.handback(HANDBACK_FORMAT),
      };
    const hb: Handback = parsed.data;
    // A member who writes the project hands back what it really changed since the task began, whatever it lists
    const writes = !step.verdict && this.writes(member);
    const snap = writes ? await this.chat.files.snapshot(project.path) : null;
    if (snap) hb.files = this.ownChanges(task, step, snap);
    const missing = step.requires.filter((k) => hb[k].length === 0);
    // An incomplete handoff goes back to the same member, in its own session, before anyone takes it
    if (missing.length)
      return {
        problem: `missing ${missing.join(', ')}`,
        say: { code: 'missing', missing },
        retry: retryText.missing(missing),
        hb,
        missing,
      };
    // A verdict step that gives no verdict has not judged anything
    if (step.verdict && !hb.verdict) hb.verdict = 'rework';
    // A making step's result is a new change version, unless it left the files as the last one did
    const last = store.latestVersion(task.id);
    const same =
      snap && last && !this.closed.has(last.id) && !changedFiles(store.versionSnapshot(last.id), snap).length;
    const version = snap && hb.files.length && !same ? store.addVersion(task.id, hb.files, snap) : null;
    // The log line names its version only when git kept it, so only then does the window offer its diff
    const kept = version !== null && (await this.chat.versions.mark(project.path, task.id, `version-${version}`));
    return { hb, detail: kept ? { ...hb, version } : hb };
  }

  // The task's versions that git kept, numbered as the user sees them; none outside a git repository
  async versions(taskId: number, folder = this.projectOf(this.chat.store.readTask(taskId)).path) {
    // A task that just stopped may still be keeping its last version
    await this.closing.get(taskId);
    const kept = (await this.chat.versions.kept(folder, [taskId])).get(taskId) ?? [];
    if (!kept.includes('base')) return [];
    return this.chat.store
      .listVersions(taskId)
      .map((v, n) => ({ id: v.id, label: `v${n + 1}`, files: v.files }))
      .filter((v) => kept.includes(`version-${v.id}`));
  }

  // The files under each of a session's reports, read in one go: the last version git kept, or outside a repository the
  // last one recorded, whose files can be named but not shown or put back
  async results(sessionId: number): Promise<TaskResult[]> {
    const { store, versions } = this.chat;
    // A task that just stopped may still be keeping its last version
    await Promise.all(this.closing.values());
    const all = store.listSessionVersions(sessionId);
    if (!all.length) return [];
    const kept = await versions.kept(store.projectOf(sessionId).path, [...new Set(all.map((v) => v.taskId))]);
    const reverts = store.listReverts(sessionId);
    const last = new Map<number, TaskResult>();
    for (const v of all) {
      const names = kept.get(v.taskId) ?? [];
      const isKept = names.includes('base') && names.includes(`version-${v.id}`);
      if (!isKept && last.get(v.taskId)?.kept) continue;
      const undo = reverts.get(v.taskId);
      last.set(v.taskId, {
        taskId: v.taskId,
        versionId: v.id,
        files: v.files,
        kept: isKept,
        // An undo holds until it is taken back, or the task is reopened and makes another version
        undone: !!undo?.undone && undo.at > v.createdAt,
      });
    }
    return [...last.values()];
  }

  // Where each task still open stands, step by step, with what whoever is at work was last seen doing
  progress(sessionId: number): TaskProgress[] {
    return this.chat.store
      .listTasks(sessionId)
      .filter((task) => task.status !== 'done' && !task.dismissed)
      .map((task) => this.stand(task));
  }

  // How far one task is
  stand(task: Task): TaskProgress {
    const { store, runs } = this.chat;
    return {
      taskId: task.id,
      steps: track(task.workflow, store.listStepRuns(task.id)),
      acts: [...runs.active].flatMap((a) =>
        a.taskId === task.id && a.act ? [{ memberId: a.memberId, act: a.act }] : [],
      ),
      why: ['failed', 'stopped'].includes(task.status) ? store.lastSay(task.id) : null,
    };
  }

  // What one version changed in one of the task's own files since the task began, with the version's number
  async change(taskId: number, versionId: number, file: string) {
    const { label, diffs } = await this.diffs(taskId, versionId, [file]);
    return diffs.length ? { label, diff: diffs[0] } : null;
  }

  private async diffs(taskId: number, versionId: number, files: string[]) {
    const { folder, v } = await this.version(taskId, versionId);
    const own = files.filter((file) => v?.files.includes(file));
    if (!v || !own.length) return { label: '', diffs: [] };
    return { label: v.label, diffs: await this.chat.versions.diff(folder, taskId, 'base', `version-${v.id}`, own) };
  }

  // Every file of a version with its status and changed lines, in one call however many there are
  async changed(taskId: number, versionId: number) {
    const { folder, v } = await this.version(taskId, versionId);
    return v ? this.chat.versions.count(folder, taskId, 'base', `version-${v.id}`, v.files) : [];
  }

  private async version(taskId: number, versionId: number) {
    const folder = this.projectOf(this.chat.store.readTask(taskId)).path;
    return { folder, v: (await this.versions(taskId, folder)).find((x) => x.id === versionId) };
  }

  // The user's notes on lines of a version's diff go back as more words for the task; the lines are read here again, never taken from the window
  async notes(taskId: number, versionId: number, notes: { file: string; from: number; to: number; text: string }[]) {
    const { label, diffs } = await this.diffs(taskId, versionId, [...new Set(notes.map((n) => n.file))]);
    const read = [];
    for (const note of notes) {
      const lines = diffs.find((d) => d.file === note.file)?.lines ?? [];
      const picked = lines.slice(note.from, note.to + 1);
      if (note.to < note.from || picked.length !== note.to - note.from + 1 || picked.some((l) => l.kind === 'hunk'))
        throw new Error(`Task #${taskId} has no lines ${note.from}-${note.to} in ${note.file}`);
      read.push({ ...note, label, lines });
    }
    return this.reopen(taskId, notesText(read), { by: 'user' });
  }

  // A task being undone is not reopened or resumed until its files are back
  reverting = new Set<number>();

  // An ended task's files go back as they were when it began, or after such an undo forward to what it made; one changed since is left and named
  async revert(taskId: number, again = false): Promise<Reverted> {
    const { store, runs } = this.chat;
    const task = store.readTask(taskId);
    if (!ENDED.includes(task.status) || runs.ofTask(taskId).length || this.reverting.has(taskId))
      return { ok: false, why: { code: 'revert.active', title: task.title } };
    this.reverting.add(taskId);
    try {
      await this.closing.get(taskId);
      return await this.moveFiles(task, again);
    } finally {
      this.reverting.delete(taskId);
    }
  }

  private async moveFiles(task: Task, again: boolean): Promise<Reverted> {
    const { store, versions, runs, files } = this.chat;
    const taskId = task.id;
    const project = this.projectOf(task);
    const last = (await this.versions(taskId, project.path)).at(-1);
    if (!last) return { ok: false, why: { code: 'revert.none', title: task.title } };
    // The files are held while they go back, so a task at work never writes one halfway
    const locks = runs.locksOf(project);
    const paths = last.files.map((f) => files.realPath(path.join(project.path, f)));
    const holders = locks.blockers(taskId, paths);
    if (holders.length) return { ok: false, why: { code: 'revert.busy', title: task.title, tasks: holders } };
    locks.take(taskId, paths);
    try {
      const made = `version-${last.id}`;
      const [to, from] = again ? [made, 'base'] : ['base', made];
      const { restored, kept } = await versions.restore(project.path, taskId, to, from, last.files);
      if (!restored.length && !kept.length) return { ok: true, restored, kept };
      store.addEvent({
        sessionId: task.sessionId,
        taskId,
        memberId: null,
        kind: 'revert',
        say: { code: again ? 'task.remade' : 'task.reverted', title: task.title, restored, kept },
        detail: null,
      });
      this.chat.emit('changed', { topic: 'tasks', sessionId: task.sessionId });
      if (restored.length)
        this.chat.librarian.run(
          task.sessionId,
          again
            ? `[Task #${taskId} back] The user took the undo of task #${taskId} (${task.title}) back: ${restored.join(', ')} hold that task's work again. Fold this into the wiki.`
            : `[Task #${taskId} undone] The user put ${restored.join(', ')} back as they were before task #${taskId} (${task.title}); what the wiki took from that task may no longer hold. Fold this into the wiki.`,
        );
      return { ok: true, restored, kept };
    } finally {
      await locks.release(taskId);
    }
  }

  // Files changed since the task began that this task wrote: under a path it reserved, or handed back by an earlier step
  ownChanges(task: Task, step: Step, snap: Snapshot) {
    const { store, runs } = this.chat;
    const all = changedFiles(store.readBaseline(task.id), snap);
    const locks = runs.locksOf(this.projectOf(task));
    const done = store.listStepRuns(task.id);
    // Reservations live in memory: with none seen, or a run of this step cut by a restart, nothing tells the task's writes apart
    const cut = done.some((r) => r.stepId === step.id && r.error === RESTARTED);
    if (!locks.touched.get(task.id)?.size || cut) return all;
    const making = new Set(task.workflow.steps.filter((s) => !s.verdict).map((s) => s.id));
    const earlier = done.flatMap((r) => (making.has(r.stepId) && r.status === 'done' ? (r.handback?.files ?? []) : []));
    return all.filter((f) => earlier.includes(f) || locks.wrote(task.id, f));
  }

  // The checks the app still wants on what the task changed, by the project's own rules for code and documents
  private owed(task: Task, runs: StepRun[]): Step[] {
    const projectId = this.projectOf(task).id;
    const hired = new Set(this.workers(projectId).map((m) => m.key));
    const rules = (kind: string) => {
      const checks = checksOf(this.chat.workflows.current(projectId, kind).rules);
      const able = checks.filter((s) => hired.has(s.role));
      return able.length ? able : checks;
    };
    return owedChecks(task.workflow, runs, {
      writes: (s) => this.writes(this.memberFor(task, s)),
      who: (s) => baseKey(this.memberFor(task, s).key),
      code: rules('code'),
      doc: rules('doc'),
    });
  }

  // The members a step may be given to: hired, not a copy, and not one who talks to the user or keeps the wiki
  workers(projectId: number) {
    return this.chat.store
      .listMembers(projectId)
      .filter((m) => m.status === 'hired' && !m.temp && !['interpreter', 'librarian'].includes(m.key));
  }

  finish(task: Task) {
    this.move(task.id, 'DONE', '', { code: 'task.done', title: task.title });
    this.dismissTemps(task);
    void this.chat.tell(task.sessionId, report(this, task, DONE), [], task.id);
    this.chat.librarian.afterTask(task, report(this, task, DONE, true));
  }

  // Stopped by a usage limit or a connection that does not work, with that on its line, for the user to resume
  pause(task: Task, why: Say) {
    const { title } = task;
    const line: Say =
      why.code === 'chat.limit'
        ? { code: 'task.limit', title, until: why.until }
        : { code: 'task.blocked', title, why };
    if (!this.move(task.id, 'PAUSE', '', line)) return;
    void this.chat.tell(task.sessionId, report(this, task, why), [], task.id);
  }

  // A report the interpreter could not give is asked of it again, as the task stands now
  tellAgain(taskId: number) {
    const { store } = this.chat;
    const task = store.readTask(taskId);
    const said = store.lastSay(taskId);
    const why =
      said?.code === 'task.limit' ? ({ code: 'chat.limit', until: said.until } as Say) : (said?.why as Say | undefined);
    return this.chat.tell(
      task.sessionId,
      report(this, task, task.status === 'done' ? DONE : (why ?? STOPPED)),
      [],
      taskId,
    );
  }

  // A copy of a member for one step: the same definition and permissions, gone once the task ends
  copy(task: Task, step: Step, m: Member) {
    const { store } = this.chat;
    const project = this.projectOf(task);
    const key = `${m.key}-${task.id}-${step.id}`;
    const members = store.listMembers(project.id);
    const n = members.filter((x) => x.key.startsWith(`${m.key}-`)).length + 2;
    const copy =
      members.find((x) => x.key === key) ??
      store.addMember(project.id, {
        key,
        nickname: `${this.chat.crew.nicknameOf(m)}${n}`,
        model: m.model,
        openModel: m.openModel,
        temp: true,
      });
    if (copy.status !== 'hired') this.chat.members.rehire(copy.id);
    if (Object.keys(m.config).length) store.writeConfig(copy.id, m.config, { code: 'perm.copied' });
    store.assign(task.id, step.id, copy.id);
    this.chat.emit('changed', { topic: 'members' });
    return copy;
  }

  // A failing task that has a plan goes back to it once, to plan the steps still left; a second failure stops it for the user
  replan(task: Task, runs: StepRun[], why: Say) {
    if (runs.some((r) => isReplan(r))) return false;
    // Without a plan to redo, the lead hears why and the user decides
    const target = planStep(task.workflow);
    if (!target) return false;
    const { store } = this.chat;
    store.addUserRework(task.id, this.memberFor(task, target).id, target.id, `${REPLAN}${whyText(why)}`);
    store.writeTaskStatus(task.id, task.status, task.stage, { code: 'task.replan', title: task.title, why });
    return true;
  }

  fail(task: Task, why: Say) {
    if (!this.move(task.id, 'FAIL', '', { code: 'task.fail', title: task.title, why })) return;
    this.dismissTemps(task);
    void this.chat.tell(task.sessionId, report(this, task, why), [], task.id);
    this.chat.librarian.afterTask(task, report(this, task, why, true));
  }

  // A copy's work is the task it came for; once that ends and nothing else needs it, it leaves
  dismissTemps(task: Task) {
    const { store } = this.chat;
    const open = store.listTasks(task.sessionId).filter((t) => t.id !== task.id && !ENDED.includes(t.status));
    for (const m of this.copies(task))
      if (!open.some((t) => this.copies(t).some((x) => x.id === m.id))) this.chat.members.fire(m.id);
  }

  // The copies a task's steps were handed to
  copies(task: Task) {
    const { store } = this.chat;
    return task.workflow.steps
      .map((s) => s.id)
      .map((id) => store.assignee(task.id, id))
      .flatMap((id) => (id ? [store.readMemberById(id)] : []))
      .filter((m) => m.temp);
  }

  // A task taken up again gets back the copies that left when it ended
  rehire(task: Task) {
    for (const m of this.copies(task)) if (m.status !== 'hired') this.chat.members.rehire(m.id);
  }
}
// Every code task carries the scope the app sets
const scoped = (w: Workflow, request: string) =>
  w.kind === 'code' || w.steps.some((s) => s.role === 'coder') ? `${request}\n\n${CODE_SCOPE}` : request;
