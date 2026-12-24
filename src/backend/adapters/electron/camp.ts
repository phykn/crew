import type { Chat } from '../../app/chat';
import type { StepRun } from '../../domain/records';
import { JUDGE } from '../../domain/task';

// scene names what plays, for the window to word: a report, a failed task, a note or its answer, a failed step, a redo
type CampLine = {
  id: number;
  who: string;
  to?: string;
  scene: 'report' | 'failed' | 'note' | 'answer' | 'stepFailed' | 'rework';
  kind: 'work' | 'rework' | 'chat';
};

// What someone is at work on: a task's step by its name, or a run without one: the interpreter answering the user, the
// librarian keeping the record, a colleague asked during someone else's step
export type CampWork = { since: string } & ({ step: string } | { run: 'answer' | 'record' | 'help' });

// What the camp shows for one session: who is at work on what, who waits on the user, how the last task ended, and the
// record lines after one the window has seen that play as scenes; with none named, only where the log ends, since what
// came before is not news
export function campState(chat: Chat, sessionId: number, after?: number) {
  const { store } = chat;
  const members = store.listMembers(store.projectOf(sessionId).id);
  const keyOf = (id: unknown) => members.find((m) => m.id === id)?.key;
  const working: Record<string, CampWork> = {};
  const tasks: Record<string, number> = {};
  const last: Record<string, StepRun['status']> = {};
  for (const r of store.listWork(sessionId)) {
    const key = keyOf(r.memberId);
    if (!key) continue;
    tasks[key] = r.taskId;
    last[key] = r.status;
    if (r.status !== 'running') continue;
    const step =
      store.readTask(r.taskId).workflow.steps.find((s) => s.id === r.stepId)?.label ??
      (r.stepId === JUDGE ? chat.tasks.judgeStep().label : r.stepId);
    working[key] = { step, since: r.startedAt };
  }
  for (const a of chat.runs.active) {
    const key = a.sessionId === sessionId && keyOf(a.memberId);
    if (!key || working[key]) continue;
    if (a.taskId !== null) tasks[key] = a.taskId;
    const run = a.taskId !== null ? 'help' : key === 'librarian' ? 'record' : 'answer';
    working[key] = { run, since: a.since };
  }
  // The card each of them waits on: the interpreter brings it, and the member it is about cannot go on until it is answered
  const waiting: Record<string, number> = {};
  for (const q of store.listOpenQuestions(sessionId)) {
    waiting.interpreter ??= q.id;
    const asker = keyOf(q.payload.memberId);
    if (asker) waiting[asker] ??= q.id;
  }
  const outcome = store.lastOutcome(sessionId);
  // Whose latest step was handed in, so one that failed is not marked as finished
  const done = Object.keys(last).filter((key) => last[key] === 'done');
  const now = { working, waiting, tasks, done, ended: outcome === 'done' ? ('report' as const) : outcome };
  if (after === undefined) return { ...now, log: [], last: store.lastEventId(sessionId) };
  // Scenes are read from what each line records, never from its wording: a status, a handback's verdict, a request's addressee
  const log: CampLine[] = [];
  const events = store.listEvents(sessionId, after);
  for (const e of events) {
    const who = keyOf(e.memberId);
    if (e.kind === 'status') {
      if (e.detail === 'done') log.push({ id: e.id, who: 'interpreter', scene: 'report', kind: 'work' });
      if (e.detail === 'failed') log.push({ id: e.id, who: 'interpreter', scene: 'failed', kind: 'rework' });
      continue;
    }
    if (!who || !e.detail) continue;
    const d = JSON.parse(e.detail);
    const to = keyOf(d.to);
    if (e.kind === 'request' && to) log.push({ id: e.id, who, to, scene: d.answer ? 'answer' : 'note', kind: 'chat' });
    else if (e.kind === 'step' && d.errors) log.push({ id: e.id, who, scene: 'stepFailed', kind: 'rework' });
    else if (e.kind === 'step' && d.verdict === 'rework') log.push({ id: e.id, who, scene: 'rework', kind: 'rework' });
  }
  return { ...now, log, last: events.at(-1)?.id ?? after };
}
