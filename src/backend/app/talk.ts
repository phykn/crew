import { z } from 'zod';
import { baseKey, type Say } from '../../shared';
import { failure } from '../domain/failure';
import type { Handback, Member, Question, Task } from '../domain/records';
import { ENDED, planStep, USER } from '../domain/task';
import type { Chat } from './chat';
import type { TaskProgress } from './tasks';

// What a member answers the user with in a task's own window; a change is work to do, which only the app can start
const Answer = z.object({
  reply: z.string().describe("Your answer in the user's language, a few sentences"),
  change: z
    .string()
    .optional()
    .describe(
      'Only when their words ask for something to be done, or done differently: what to do, whole in itself, for whoever works on it next. Leave out for a question',
    ),
});
const ANSWER_SCHEMA = z.toJSONSchema(Answer, { target: 'draft-7', io: 'input' }) as Record<string, unknown>;
// Where the request ends for a reader: the user's own words, which the conversation holds, and what the app adds follow
const ADDED = /\n\n(?:The user's own words:|Always in scope \(set by|More from the user:)/;
// How much of the talk so far goes with new words
const RECENT = 8;
// The status lines worth a line in the task's window; its start, its stages, and that it is done show on its card
const NEWS = [
  'task.fail',
  'task.stopped',
  'task.limit',
  'task.blocked',
  'task.restarted',
  'task.resume',
  'task.replan',
  'task.reverted',
  'task.remade',
];

type Who = { base: string; nickname: string };
export type TalkLine = { id: string; at: string } & (
  | { kind: 'request'; text: string }
  | { kind: 'user'; text: string }
  | { kind: 'reply'; who: Who; text: string }
  | { kind: 'step'; who: Who; step: string; result: Handback }
  | { kind: 'news'; say: Say }
  | { kind: 'card'; question: Question }
);
export type TaskTalk = { lines: TalkLine[]; cards: Question[]; answering: Who | null };
// A task as the first screen lists it: the card that waits on the user, and how far it is while it is open
export type BoardTask = Pick<
  Task,
  'id' | 'sessionId' | 'title' | 'kind' | 'status' | 'stage' | 'dismissed' | 'createdAt' | 'updatedAt'
> & { card: Pick<Question, 'id' | 'say'> | null; now: TaskProgress | null };
export type Board = { tasks: BoardTask[]; cards: Pick<Question, 'id' | 'sessionId' | 'say'>[] };

// The user's own talk with whoever works on a task, beside the conversation with the lead, and the list of every task
export class Talk {
  // Each task's words being answered, one after another
  private turns = new Map<number, { turn: Promise<void>; who: Who | null }>();

  constructor(private chat: Chat) {}

  // Every task of a project, whichever session it came from, and the lead's own cards
  board(projectId: number): Board {
    const { store, tasks } = this.chat;
    const open = store
      .listWaiting()
      .filter((q) => store.projectOf(q.sessionId).id === projectId)
      .map((q) => store.readQuestion(q.id));
    return {
      tasks: store.listProjectTasks(projectId).map((t) => {
        const card = open.find((q) => q.taskId === t.id);
        const shown = t.status !== 'done' && (!t.dismissed || !ENDED.includes(t.status));
        return {
          ...t,
          card: card ? { id: card.id, say: card.say } : null,
          now: shown ? tasks.stand(store.readTask(t.id)) : null,
        };
      }),
      cards: open.filter((q) => q.taskId === null).map(({ id, sessionId, say }) => ({ id, sessionId, say })),
    };
  }

  // What was asked of a task, said in it, and handed in, oldest first
  read(taskId: number): TaskTalk {
    const { store } = this.chat;
    const task = store.readTask(taskId);
    const lines: TalkLine[] = [
      {
        id: 'request',
        at: task.createdAt,
        kind: 'request',
        text: task.request.split(ADDED)[0],
      },
    ];
    for (const e of store.listTaskEvents(taskId)) {
      const line = { id: `e${e.id}`, at: e.at };
      const who = e.memberId === null ? null : this.who(store.readMemberById(e.memberId));
      const text = String(e.say.text ?? '');
      if (e.say.code === 'task.said') lines.push({ ...line, kind: 'user', text });
      else if (e.say.code === 'task.answered' && who) lines.push({ ...line, kind: 'reply', who, text });
      else if (['task.reopen', 'task.more'].includes(e.say.code)) {
        // Words said here already have their line
        if (e.say.by !== 'talk') lines.push({ ...line, kind: e.say.by === 'user' ? 'user' : 'request', text });
      } else if (e.say.code === 'step.done' && who && e.detail)
        lines.push({ ...line, kind: 'step', who, step: String(e.say.step), result: JSON.parse(e.detail) });
      else if (e.kind === 'said' || e.say.code === 'step.failed' || NEWS.includes(e.say.code))
        lines.push({ ...line, kind: 'news', say: e.say });
    }
    // What the user allowed or chose stays in sight where it was asked
    for (const { at, question } of store.listAnswered(taskId))
      lines.push({ id: `q${question.id}`, at, kind: 'card', question });
    lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const turn = this.turns.get(taskId);
    return {
      lines,
      cards: store.listOpenQuestions(task.sessionId).filter((q) => q.taskId === taskId),
      answering: turn ? (turn.who ?? this.who(this.speaker(task).member)) : null,
    };
  }

  // The user's words to a task: whoever works on it answers from a copy of its session, so the work itself is never held
  // up, and what they ask to be done goes to the step that made it
  async say(taskId: number, text: string) {
    const { store, questions, tasks } = this.chat;
    const task = store.readTask(taskId);
    this.note(task, null, { code: 'task.said', text });
    tasks.heard(task.sessionId);
    // A member's own question that takes free words is answered by them
    const card = store.listOpenQuestions(task.sessionId).find((q) => q.taskId === taskId && q.payload.free === true);
    if (card) return questions.answer(card.id, text);
    const before = this.turns.get(taskId)?.turn ?? Promise.resolve();
    const mine: { turn: Promise<void>; who: Who | null } = { turn: Promise.resolve(), who: null };
    mine.turn = before
      .then(async () => {
        // The session may have been deleted meanwhile
        if (!store.hasSession(task.sessionId)) return;
        await this.answer(store.readTask(taskId), text, mine);
      })
      .catch((err: unknown) => {
        if (!store.hasSession(task.sessionId)) return;
        const error = err instanceof Error ? err.message : String(err);
        this.note(task, null, { code: 'task.unsaid', why: { code: 'chat.error', error } });
      })
      .finally(() => {
        if (this.turns.get(taskId) !== mine) return;
        this.turns.delete(taskId);
        this.changed(task);
      });
    this.turns.set(taskId, mine);
    this.changed(task);
    await mine.turn;
  }

  private async answer(task: Task, text: string, mine: { who: Who | null }) {
    const { runs } = this.chat;
    const { member, step } = this.speaker(task);
    mine.who = this.who(member);
    const out = await runs.ask(member, task.sessionId, this.words(task, text), ANSWER_SCHEMA);
    // Nobody has begun, or their session is gone: the words go to the work as they are
    if (!out || out.lost) return this.pass(task, step, text, { code: 'task.passed' });
    if (out.status !== 'done') return this.note(task, member, { code: 'task.unsaid', why: failure(out) });
    const got = Answer.safeParse(out.structured);
    const reply = got.success ? got.data.reply : out.text;
    const change = got.success ? got.data.change?.trim() : undefined;
    if (reply) this.note(task, member, { code: 'task.answered', text: reply });
    if (change) this.pass(task, step, change === text ? text : `${text}\n\nWhat this means for the work: ${change}`);
  }

  // Reopens the task with the words, or has a task at work redo the step once its turn ends
  private pass(task: Task, step: string | undefined, text: string, said?: Say) {
    const went = this.chat.tasks.reopen(task.id, text, { step, by: 'talk' });
    if (!went) this.note(task, null, { code: 'task.notPassed' });
    else if (said) this.note(task, null, said);
  }

  // Who answers for a task: whoever is making it now, else who made it last, else whoever is at it, with the step a
  // change would go back to
  private speaker(task: Task): { member: Member; step?: string } {
    const { store, tasks } = this.chat;
    const plan = planStep(task.workflow)?.id;
    const making = new Set(task.workflow.steps.filter((s) => !s.verdict && s.id !== plan).map((s) => s.id));
    const all = store.listStepRuns(task.id).filter((r) => r.stepId !== USER);
    const made = all.filter((r) => making.has(r.stepId));
    const run =
      made.findLast((r) => r.status === 'running') ??
      made.findLast((r) => r.status === 'done') ??
      all.findLast((r) => r.status === 'running') ??
      all.at(-1);
    if (!run) return { member: tasks.memberFor(task, task.workflow.steps[0]) };
    return {
      member: store.readMemberById(run.memberId),
      // One under way is taken up again when it ends
      step: making.has(run.stepId) ? run.stepId : undefined,
    };
  }

  private words(task: Task, text: string) {
    const { tasks } = this.chat;
    const said = this.read(task.id)
      .lines.flatMap((l) => (l.kind === 'user' ? [`User: ${l.text}`] : l.kind === 'reply' ? [`Crew: ${l.text}`] : []))
      .slice(-RECENT - 1, -1);
    const steps = tasks.stand(task).steps.map((s) => `${s.label}: ${STANDS[s.state]}`);
    return [
      `The user writes to you in the window of task #${task.id} "${task.title}" (${task.status}; ${steps.join(', ')}).`,
      ...(said.length ? ['Said there so far:', ...said] : []),
      `Their words now: ${text}`,
      ENDED.includes(task.status)
        ? 'If they want something done, put it in change: the app reopens the task with it, so say it will be done, not that it is.'
        : 'If they want something done, put it in change: the app hands it to the work under way, so say it will be done, not that it is.',
    ].join('\n\n');
  }

  private who(m: Member): Who {
    return { base: baseKey(m.key), nickname: this.chat.crew.nicknameOf(m) };
  }

  private note(task: Task, member: Member | null, say: Say) {
    this.chat.store.addEvent({
      sessionId: task.sessionId,
      taskId: task.id,
      memberId: member?.id ?? null,
      kind: 'said',
      say,
      detail: null,
    });
    this.changed(task);
  }

  private changed(task: Task) {
    this.chat.emit('changed', { topic: 'tasks', sessionId: task.sessionId });
  }
}

const STANDS = { done: 'done', work: 'under way', back: 'to be done again', left: 'not begun' };
