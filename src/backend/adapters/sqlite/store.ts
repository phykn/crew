import { DatabaseSync, type StatementSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentEngine } from '../../domain/providers';
import { ALLOW, CANCEL } from '../../domain/answers';
import { RESTARTED } from '../../domain/task';
import type { Workflow } from '../../domain/workflow';
import type { RunSpend } from '../../domain/usage';
import type { Records } from '../../app/ports';
import { MIGRATIONS } from './migrations';
import { ACTIVE, type Image, type Mode, type Say } from '../../../shared';
import {
  changedFiles,
  type Snapshot,
  type Project,
  type ListedProject,
  type ListedSession,
  type Session,
  type Member,
  type AgentSession,
  type Question,
  type Message,
  type Event,
  type TaskStatus,
  type Task,
  type PeerLine,
  type PeerRequest,
  type Handback,
  type Version,
  type StepRun,
  type RunResult,
} from '../../domain/records';

const PROJECT = 'SELECT id, path, name, mode FROM projects';
const AT_WORK = ACTIVE.map((status) => `'${status}'`).join(', ');
const SESSION = 'SELECT id, project_id AS projectId, number, created_at AS createdAt, title FROM sessions';
type MemberRow = Omit<Member, 'config' | 'temp' | 'leaving'> & { config: string; temp: number; leaving: number };
const MEMBER =
  'SELECT id, project_id AS projectId, key, nickname, model, open_model AS openModel, status, config, temp, leaving FROM members';
const toMember = (r: MemberRow): Member => ({
  ...r,
  config: JSON.parse(r.config),
  temp: r.temp === 1,
  leaving: r.leaving === 1,
});
type QuestionRow = Omit<Question, 'options' | 'payload' | 'say'> & {
  options: string;
  payload: string;
  say: string;
};
const QUESTION =
  'SELECT id, session_id AS sessionId, task_id AS taskId, kind, say, options, payload, answer FROM questions';
const toQuestion = (r: QuestionRow): Question => ({
  ...r,
  say: JSON.parse(r.say),
  options: JSON.parse(r.options),
  payload: JSON.parse(r.payload),
});
type TaskRow = Omit<Task, 'workflow' | 'dismissed'> & { workflow: string; dismissed: number };
const TASK =
  'SELECT id, session_id AS sessionId, kind, title, request, workflow, status, stage, dismissed, created_at AS createdAt, updated_at AS updatedAt FROM tasks';
const toTask = (r: TaskRow): Task => ({ ...r, workflow: JSON.parse(r.workflow), dismissed: !!r.dismissed });
type EventRow = Omit<Event, 'say'> & { say: string };
const EVENT =
  'SELECT id, session_id AS sessionId, task_id AS taskId, member_id AS memberId, kind, say, detail, at FROM events';
const toEvent = (r: EventRow): Event => ({ ...r, say: JSON.parse(r.say) });
type StepRunRow = Omit<StepRun, 'handback'> & { handback: string | null };

function now() {
  return new Date().toISOString();
}

export class Store implements Records {
  db: DatabaseSync;
  // Every statement is prepared once and kept, since the same few run many times over a task
  private statements = new Map<string, StatementSync>();

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    // WAL lets the window read while an agent run writes its record
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate(file);
  }

  migrate(file: string) {
    const done = (this.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (done && done < MIGRATIONS.length) this.backUp(file, `${file}.v${done}.bak`);
    MIGRATIONS.slice(done).forEach((sql, i) => {
      this.transact(() => {
        this.db.exec(sql);
        this.db.exec(`PRAGMA user_version = ${done + i + 1}`);
      });
    });
  }

  // An older app cannot read a migrated record, so the way back is a copy; without one nothing is migrated
  private backUp(file: string, copy: string) {
    if (file === ':memory:' || fs.existsSync(copy)) return;
    const part = `${copy}.part`;
    fs.rmSync(part, { force: true });
    this.db.prepare('VACUUM INTO ?').run(part);
    fs.renameSync(part, copy);
  }

  private prepare(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) this.statements.set(sql, (statement = this.db.prepare(sql)));
    return statement;
  }

  transact<T>(fn: () => T): T {
    // Inside another transaction this one is simply part of it
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  addProject(dir: string): Project {
    const full = path.resolve(dir);
    this.prepare('INSERT OR IGNORE INTO projects (path, name, added_at) VALUES (?, ?, ?)').run(
      full,
      path.basename(full),
      now(),
    );
    return this.prepare(`${PROJECT} WHERE path = ?`).get(full) as Project;
  }

  // A folder deleted outside the app keeps its project and history until the user removes it
  listProjects(): ListedProject[] {
    return (this.prepare(`${PROJECT} ORDER BY added_at DESC, id DESC`).all() as Project[]).map((p) => ({
      ...p,
      missing: !fs.existsSync(p.path),
    }));
  }

  setMode(id: number, mode: Mode) {
    this.prepare('UPDATE projects SET mode = ? WHERE id = ?').run(mode, id);
  }

  readProject(id: number): Project {
    const row = this.prepare(`${PROJECT} WHERE id = ?`).get(id) as Project | undefined;
    if (!row) throw new Error(`no project ${id}`);
    return row;
  }

  createSession(projectId: number): Session {
    const { next } = this.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM sessions WHERE project_id = ?').get(
      projectId,
    ) as { next: number };
    const { lastInsertRowid } = this.prepare(
      'INSERT INTO sessions (project_id, number, created_at) VALUES (?, ?, ?)',
    ).run(projectId, next, now());
    return this.readSession(Number(lastInsertRowid));
  }

  projectOf(sessionId: number): Project {
    return this.readProject(this.readSession(sessionId).projectId);
  }

  hasSession(id: number) {
    return !!this.prepare('SELECT 1 FROM sessions WHERE id = ?').get(id);
  }

  readSession(id: number): Session {
    const row = this.prepare(`${SESSION} WHERE id = ?`).get(id) as Session | undefined;
    if (!row) throw new Error(`no session ${id}`);
    return row;
  }

  // What deleting would take with it, shown before the user confirms
  impact(where: { sessionId: number } | { projectId: number }) {
    const scope =
      'sessionId' in where ? 'session_id = ?' : 'session_id IN (SELECT id FROM sessions WHERE project_id = ?)';
    const arg = 'sessionId' in where ? where.sessionId : where.projectId;
    const count = (table: string) =>
      (this.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${scope}`).get(arg) as { n: number }).n;
    const sessions =
      'sessionId' in where
        ? 1
        : (this.prepare('SELECT COUNT(*) AS n FROM sessions WHERE project_id = ?').get(arg) as { n: number }).n;
    return { sessions, tasks: count('tasks'), events: count('events'), messages: count('messages') };
  }

  // Only the record goes; the project folder on disk is never touched
  deleteSession(sessionId: number) {
    this.transact(() => {
      // Rows that point at each other inside the session go together; checked once the whole delete is done
      this.db.exec('PRAGMA defer_foreign_keys = ON');
      const { projectId } = this.readSession(sessionId);
      this.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
      this.dropSnapshots(projectId);
    });
  }

  removeProject(projectId: number) {
    this.transact(() => {
      this.db.exec('PRAGMA defer_foreign_keys = ON');
      this.prepare('DELETE FROM sessions WHERE project_id = ?').run(projectId);
      this.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
    });
  }

  // Each session's agent sessions, for the project tree
  listAgentTree(sessionId: number) {
    return this.prepare(
      `SELECT a.id, a.member_id AS memberId, (SELECT COUNT(*) FROM runs r WHERE r.agent_session_id = a.id) AS runs
         FROM agent_sessions a WHERE a.session_id = ? ORDER BY a.id`,
    ).all(sessionId) as { id: number; memberId: number; runs: number }[];
  }

  // Only an unnamed session takes a name, so a name the user gave is kept
  nameSession(id: number, title: string) {
    this.prepare('UPDATE sessions SET title = ? WHERE id = ? AND title IS NULL').run(title, id);
  }

  renameSession(id: number, title: string) {
    this.prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, id);
  }

  // Newest talk first, each with what it is at, so a card waiting in a session that is not open shows in the list
  listSessions(projectId: number): ListedSession[] {
    return this.prepare(
      `SELECT s.id, s.project_id AS projectId, s.number, s.created_at AS createdAt, s.title,
         COALESCE((SELECT m.created_at FROM messages m WHERE m.session_id = s.id ORDER BY m.id DESC LIMIT 1), s.created_at) AS lastAt,
         CASE
           WHEN EXISTS (SELECT 1 FROM questions q WHERE q.session_id = s.id AND q.answer IS NULL) THEN 'waiting'
           WHEN EXISTS (SELECT 1 FROM tasks t WHERE t.session_id = s.id AND t.status IN (${AT_WORK})) THEN 'working'
         END AS state
       FROM sessions s WHERE s.project_id = ? ORDER BY lastAt DESC, s.number DESC`,
    ).all(projectId) as ListedSession[];
  }

  seedMembers(projectId: number, defs: { key: string; nickname: string; model: string }[]) {
    const insert = this.prepare('INSERT OR IGNORE INTO members (project_id, key, nickname, model) VALUES (?, ?, ?, ?)');
    for (const d of defs) insert.run(projectId, d.key, d.nickname, d.model);
  }

  listMembers(projectId: number): Member[] {
    return (this.prepare(`${MEMBER} WHERE project_id = ? ORDER BY id`).all(projectId) as MemberRow[]).map(toMember);
  }

  readMember(projectId: number, key: string): Member {
    const row = this.prepare(`${MEMBER} WHERE project_id = ? AND key = ?`).get(projectId, key) as MemberRow | undefined;
    if (!row) throw new Error(`no member ${key} in project ${projectId}`);
    return toMember(row);
  }

  addMember(projectId: number, m: Pick<Member, 'key' | 'nickname' | 'model' | 'openModel' | 'temp'>): Member {
    const { lastInsertRowid } = this.prepare(
      'INSERT INTO members (project_id, key, nickname, model, open_model, temp) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(projectId, m.key, m.nickname, m.model, m.openModel, m.temp ? 1 : 0);
    return this.readMemberById(Number(lastInsertRowid));
  }

  writeLeaving(id: number, leaving: boolean) {
    this.prepare('UPDATE members SET leaving = ? WHERE id = ?').run(leaving ? 1 : 0, id);
  }

  assign(taskId: number, stepId: string, memberId: number) {
    this.prepare('INSERT OR REPLACE INTO assignees (task_id, step_id, member_id) VALUES (?, ?, ?)').run(
      taskId,
      stepId,
      memberId,
    );
  }

  assignee(taskId: number, stepId: string): number | null {
    const row = this.prepare('SELECT member_id AS id FROM assignees WHERE task_id = ? AND step_id = ?').get(
      taskId,
      stepId,
    ) as { id: number } | undefined;
    return row?.id ?? null;
  }

  updateMember(id: number, change: Partial<Pick<Member, 'nickname' | 'model' | 'openModel' | 'status'>>) {
    if (change.nickname !== undefined)
      this.prepare('UPDATE members SET nickname = ? WHERE id = ?').run(change.nickname, id);
    if (change.model !== undefined) this.prepare('UPDATE members SET model = ? WHERE id = ?').run(change.model, id);
    if (change.openModel !== undefined)
      this.prepare('UPDATE members SET open_model = ? WHERE id = ?').run(change.openModel, id);
    if (change.status !== undefined) this.prepare('UPDATE members SET status = ? WHERE id = ?').run(change.status, id);
  }

  readMemberById(id: number): Member {
    const row = this.prepare(`${MEMBER} WHERE id = ?`).get(id) as MemberRow | undefined;
    if (!row) throw new Error(`no member ${id}`);
    return toMember(row);
  }

  // The config and the record of what changed land together, so no change goes unrecorded
  writeConfig(id: number, config: Record<string, unknown>, change: Say) {
    this.transact(() => {
      this.prepare('UPDATE members SET config = ? WHERE id = ?').run(JSON.stringify(config), id);
      this.prepare('INSERT INTO permission_changes (member_id, change, at) VALUES (?, ?, ?)').run(
        id,
        JSON.stringify(change),
        now(),
      );
    });
  }

  listPermissionChanges(memberId: number): { say: Say; at: string }[] {
    const rows = this.prepare('SELECT change, at FROM permission_changes WHERE member_id = ? ORDER BY id').all(
      memberId,
    ) as { change: string; at: string }[];
    return rows.map((r) => ({ say: JSON.parse(r.change), at: r.at }));
  }

  openAgentSession(sessionId: number, memberId: number, engine: AgentEngine = 'claude'): AgentSession {
    this.prepare('INSERT OR IGNORE INTO agent_sessions (session_id, member_id, created_at) VALUES (?, ?, ?)').run(
      sessionId,
      memberId,
      now(),
    );
    const id = engine === 'claude' ? 'claude_id' : 'opencode_id';
    const model = engine === 'claude' ? 'model' : 'opencode_model';
    return this.prepare(
      `SELECT id, session_id AS sessionId, member_id AS memberId, ${id} AS sessionRef, ${model} AS model
         FROM agent_sessions WHERE session_id = ? AND member_id = ?`,
    ).get(sessionId, memberId) as AgentSession;
  }

  writeAgentId(agentSessionId: number, engine: AgentEngine, session: string, model: string) {
    const id = engine === 'claude' ? 'claude_id' : 'opencode_id';
    const column = engine === 'claude' ? 'model' : 'opencode_model';
    this.prepare(`UPDATE agent_sessions SET ${id} = ?, ${column} = ? WHERE id = ?`).run(session, model, agentSessionId);
  }

  listAgentRefs(sessionId: number, engine: AgentEngine) {
    const id = engine === 'claude' ? 'claude_id' : 'opencode_id';
    return (
      this.prepare(`SELECT ${id} AS ref FROM agent_sessions WHERE session_id = ? AND ${id} IS NOT NULL`).all(
        sessionId,
      ) as { ref: string }[]
    ).map((row) => row.ref);
  }

  loseAgentSession(agentSessionId: number, engine: AgentEngine) {
    const column = engine === 'claude' ? 'model' : 'opencode_model';
    this.prepare(`UPDATE agent_sessions SET ${column} = NULL WHERE id = ?`).run(agentSessionId);
  }

  addMessage(
    sessionId: number,
    author: Message['author'],
    text: string,
    questionId: number | null = null,
    images: Image[] = [],
    taskId: number | null = null,
    say: Say | null = null,
  ) {
    this.transact(() => {
      const { lastInsertRowid } = this.prepare(
        'INSERT INTO messages (session_id, author, text, say, created_at, question_id, task_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(sessionId, author, text, say && JSON.stringify(say), now(), questionId, taskId);
      const add = this.prepare('INSERT INTO message_images (message_id, n, media_type, data) VALUES (?, ?, ?, ?)');
      images.forEach((i, n) => add.run(lastInsertRowid, n, i.mediaType, i.data));
    });
  }

  // Pictures are only counted here; the window loads each one by its address when it shows it
  listMessages(sessionId: number): Message[] {
    const rows = this.prepare(
      'SELECT id, session_id AS sessionId, author, text, say, (SELECT COUNT(*) FROM message_images WHERE message_id = messages.id) AS imageCount, created_at AS createdAt, question_id AS questionId, task_id AS taskId FROM messages WHERE session_id = ? ORDER BY id',
    ).all(sessionId) as (Omit<Message, 'question' | 'say'> & { questionId: number | null; say: string | null })[];
    const asked = rows.some((m) => m.questionId)
      ? new Map(
          (this.prepare(`${QUESTION} WHERE session_id = ?`).all(sessionId) as QuestionRow[]).map((q) => [q.id, q]),
        )
      : null;
    return rows.map(({ questionId, ...m }) => ({
      ...m,
      say: m.say ? JSON.parse(m.say) : null,
      question: questionId ? toQuestion(asked!.get(questionId)!) : null,
    }));
  }

  readImage(messageId: number, n: number): Image | null {
    const row = this.prepare(
      'SELECT media_type AS mediaType, data FROM message_images WHERE message_id = ? AND n = ?',
    ).get(messageId, n) as Image | undefined;
    return row ?? null;
  }

  addQuestion(q: Omit<Question, 'id' | 'answer'>): number {
    const { lastInsertRowid } = this.prepare(
      'INSERT INTO questions (session_id, task_id, kind, say, options, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(
      q.sessionId,
      q.taskId,
      q.kind,
      JSON.stringify(q.say),
      JSON.stringify(q.options),
      JSON.stringify(q.payload),
      now(),
    );
    return Number(lastInsertRowid);
  }

  readQuestion(id: number): Question {
    const row = this.prepare(`${QUESTION} WHERE id = ?`).get(id) as QuestionRow | undefined;
    if (!row) throw new Error(`no question ${id}`);
    return toQuestion(row);
  }

  listOpenQuestions(sessionId: number): Question[] {
    return (
      this.prepare(`${QUESTION} WHERE session_id = ? AND answer IS NULL ORDER BY id`).all(sessionId) as QuestionRow[]
    ).map(toQuestion);
  }

  // A task's cards the user is done with, oldest first, with when each was asked
  listAnswered(taskId: number): { at: string; question: Question }[] {
    const rows = this.prepare(
      'SELECT id, created_at AS at FROM questions WHERE task_id = ? AND answer IS NOT NULL ORDER BY id',
    ).all(taskId) as { id: number; at: string }[];
    return rows.map(({ id, at }) => ({ at, question: this.readQuestion(id) }));
  }

  // Every card waiting for the user, oldest first
  listWaiting(): { id: number; sessionId: number }[] {
    return this.prepare('SELECT id, session_id AS sessionId FROM questions WHERE answer IS NULL ORDER BY id').all() as {
      id: number;
      sessionId: number;
    }[];
  }

  // A task's open cards, or with no task those of the session's own conversation
  openQuestionIds(sessionId: number, taskId: number | null): number[] {
    return (
      this.prepare('SELECT id FROM questions WHERE session_id = ? AND task_id IS ? AND answer IS NULL').all(
        sessionId,
        taskId,
      ) as { id: number }[]
    ).map((r) => r.id);
  }

  // Work cut off by a restart: its runs were lost with the process, so the task waits stopped for the user to resume it
  recoverInterrupted() {
    this.transact(() => {
      const cut = this.prepare(
        "SELECT id, session_id AS sessionId, title FROM tasks WHERE status IN ('running', 'reviewing', 'fixing', 'waiting', 'stopping') ORDER BY id",
      ).all() as { id: number; sessionId: number; title: string }[];
      // Whatever the interpreter was at when the app closed, nothing after it says how it went
      const silent = (since: string, session: string) =>
        `NOT EXISTS (SELECT 1 FROM messages g WHERE g.session_id = ${session} AND g.author = 'secretary'
           AND (g.text <> '' OR g.say IS NOT NULL) AND g.created_at >= ${since})`;
      const untold = this.prepare(
        `SELECT id, session_id AS sessionId, title FROM tasks t WHERE status = 'done' AND ${silent('t.updated_at', 't.session_id')} ORDER BY id`,
      ).all() as typeof cut;
      const unanswered = this.prepare(
        `SELECT DISTINCT a.session_id AS sessionId FROM runs r JOIN agent_sessions a ON a.id = r.agent_session_id
           JOIN members m ON m.id = a.member_id
         WHERE r.status = 'running' AND r.side = 0 AND m.key = 'interpreter' AND ${silent('r.started_at', 'a.session_id')}`,
      ).all() as { sessionId: number }[];
      this.prepare("UPDATE step_runs SET status = 'stopped', error = ? WHERE status = 'running'").run(RESTARTED);
      this.prepare("UPDATE runs SET status = 'stopped', error = ? WHERE status = 'running'").run(RESTARTED);
      for (const { id } of cut) this.writeTaskStatus(id, 'stopped', '', { code: 'task.restarted' });
      for (const t of untold)
        this.addMessage(t.sessionId, 'secretary', '', null, [], t.id, { code: 'chat.untold', title: t.title });
      for (const sessionId of new Set([...cut, ...unanswered].map((x) => x.sessionId))) {
        const tasks = cut.filter((t) => t.sessionId === sessionId);
        // A report that never came is told above, as the task it was about
        const answer =
          unanswered.some((x) => x.sessionId === sessionId) && !untold.some((t) => t.sessionId === sessionId);
        if (!tasks.length && !answer) continue;
        const say = { code: 'chat.restarted', titles: tasks.map((t) => t.title), answer };
        this.addMessage(sessionId, 'secretary', '', null, [], tasks.length === 1 ? tasks[0].id : null, say);
      }
      // No run is left waiting on a card after a restart, so an open one is closed
      this.prepare('UPDATE questions SET answer = ?, answered_at = ? WHERE answer IS NULL').run(CANCEL, now());
    });
  }

  answerQuestion(id: number, answer: string) {
    this.prepare('UPDATE questions SET answer = ?, answered_at = ? WHERE id = ? AND answer IS NULL').run(
      answer,
      now(),
      id,
    );
  }

  // An approval counts only inside the task (or, before tasks, the session) it was given in, and only until the member's permissions change
  isGranted(sessionId: number, taskId: number | null, memberId: number, tool: string) {
    const row = this.prepare(
      `SELECT 1 FROM questions q WHERE session_id = ? AND task_id IS ? AND kind = 'approval' AND answer = ?
         AND json_extract(payload, '$.memberId') = ? AND json_extract(payload, '$.tool') = ?
         AND answered_at > COALESCE((SELECT MAX(at) FROM permission_changes WHERE member_id = ?), '')`,
    ).get(sessionId, taskId, ALLOW, memberId, tool, memberId);
    return !!row;
  }

  addEvent(e: Omit<Event, 'id' | 'at'>) {
    this.prepare(
      'INSERT INTO events (session_id, task_id, member_id, kind, say, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(e.sessionId, e.taskId, e.memberId, e.kind, JSON.stringify(e.say), e.detail, now());
  }

  // The whole log, or only the lines written since the one named
  listEvents(sessionId: number, after = 0): Event[] {
    return (
      this.prepare(`${EVENT} WHERE session_id = ? AND id > ? ORDER BY id`).all(sessionId, after) as EventRow[]
    ).map(toEvent);
  }

  listTaskEvents(taskId: number): Event[] {
    return (this.prepare(`${EVENT} WHERE task_id = ? ORDER BY id`).all(taskId) as EventRow[]).map(toEvent);
  }

  listSaid(sessionId: number, since: string): Event[] {
    return (
      this.prepare(`${EVENT} WHERE session_id = ? AND kind = 'said' AND at > ? ORDER BY id`).all(
        sessionId,
        since,
      ) as EventRow[]
    ).map(toEvent);
  }

  lastEventId(sessionId: number): number {
    const row = this.prepare('SELECT MAX(id) AS id FROM events WHERE session_id = ?').get(sessionId) as {
      id: number | null;
    };
    return row.id ?? 0;
  }

  lastOutcome(sessionId: number): 'done' | 'failed' | null {
    const row = this.prepare(
      `SELECT detail FROM events e WHERE id = (SELECT MAX(id) FROM events WHERE session_id = ? AND kind = 'status')
         AND detail IN ('done', 'failed') AND NOT EXISTS
         (SELECT 1 FROM messages WHERE session_id = e.session_id AND author = 'user' AND created_at > e.at)`,
    ).get(sessionId) as { detail: 'done' | 'failed' } | undefined;
    return row?.detail ?? null;
  }

  startRun(
    agentSessionId: number,
    model: string,
    taskId: number | null = null,
    side = false,
    engine: AgentEngine = 'claude',
  ): number {
    const { lastInsertRowid } = this.prepare(
      "INSERT INTO runs (agent_session_id, model, started_at, status, task_id, side, engine) VALUES (?, ?, ?, 'running', ?, ?, ?)",
    ).run(agentSessionId, model, now(), taskId, side ? 1 : 0, engine);
    return Number(lastInsertRowid);
  }

  finishRun(id: number, out: RunResult) {
    const u = out.usage;
    this.prepare(
      'UPDATE runs SET ended_at = ?, status = ?, turns = ?, input_tokens = ?, output_tokens = ?, cost_usd = ?, error = ? WHERE id = ?',
    ).run(now(), out.status, u.turns, u.inputTokens, u.outputTokens, u.costUsd, out.error ?? null, id);
  }

  // Runs per member and model in a session: how many, how long, how many tokens, what it cost
  listRunSpend(sessionId: number): RunSpend[] {
    const rows = this.prepare(
      `SELECT a.member_id AS memberId, r.agent_session_id AS agentSessionId, r.model,
                COALESCE((julianday(r.ended_at) - julianday(r.started_at)) * 86400, 0) AS seconds,
                r.input_tokens AS inputTokens, r.output_tokens AS outputTokens, r.cost_usd AS costUsd, r.side, r.engine
         FROM runs r JOIN agent_sessions a ON a.id = r.agent_session_id WHERE a.session_id = ? ORDER BY r.id`,
    ).all(sessionId) as (Omit<RunSpend, 'side'> & { side: number })[];
    return rows.map((r) => ({ ...r, side: r.side === 1 }));
  }

  createTask(t: { sessionId: number; kind: string; title: string; request: string; workflow: Workflow }): Task {
    const { lastInsertRowid } = this.prepare(
      "INSERT INTO tasks (session_id, kind, title, request, workflow, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)",
    ).run(t.sessionId, t.kind, t.title, t.request, JSON.stringify(t.workflow), now(), now());
    return this.readTask(Number(lastInsertRowid));
  }

  readTask(id: number): Task {
    const row = this.prepare(`${TASK} WHERE id = ?`).get(id) as TaskRow | undefined;
    if (!row) throw new Error(`no task ${id}`);
    return toTask(row);
  }

  listTasks(sessionId: number): Task[] {
    return (this.prepare(`${TASK} WHERE session_id = ? ORDER BY id`).all(sessionId) as TaskRow[]).map(toTask);
  }

  listProjectTasks(projectId: number) {
    const rows = this.prepare(
      `SELECT t.id, t.session_id AS sessionId, t.kind, t.title, t.status, t.stage, t.dismissed, t.created_at AS createdAt,
         t.updated_at AS updatedAt
       FROM tasks t JOIN sessions s ON s.id = t.session_id WHERE s.project_id = ? ORDER BY t.updated_at DESC, t.id DESC`,
    ).all(projectId) as Omit<TaskRow, 'request' | 'workflow'>[];
    return rows.map((r) => ({ ...r, dismissed: !!r.dismissed }));
  }

  // A failed or stopped task's card stops being pinned; the record keeps the task and its log
  dismissTask(id: number): number | null {
    const task = this.readTask(id);
    this.prepare('UPDATE tasks SET dismissed = 1, updated_at = ? WHERE id = ?').run(now(), id);
    return task.sessionId;
  }

  // A status change and its log line are written together, so the log never disagrees with the card
  writeTaskStatus(id: number, status: TaskStatus, stage: string, say: Say) {
    this.transact(() => {
      this.prepare('UPDATE tasks SET status = ?, stage = ?, updated_at = ? WHERE id = ?').run(status, stage, now(), id);
      // One put away and then taken up again is told of when it ends, as any other
      if (ACTIVE.includes(status)) this.prepare('UPDATE tasks SET dismissed = 0 WHERE id = ?').run(id);
      const task = this.readTask(id);
      this.addEvent({
        sessionId: task.sessionId,
        taskId: id,
        memberId: null,
        kind: 'status',
        say,
        detail: status,
      });
    });
  }

  startStepRun(taskId: number, stepId: string, memberId: number, versionId: number | null = null): number {
    const { lastInsertRowid } = this.prepare(
      "INSERT INTO step_runs (task_id, step_id, member_id, status, started_at, version_id) VALUES (?, ?, ?, 'running', ?, ?)",
    ).run(taskId, stepId, memberId, now(), versionId);
    return Number(lastInsertRowid);
  }

  finishStepRun(id: number, status: StepRun['status'], handback: Handback | null, error: string | null = null) {
    this.prepare(
      'UPDATE step_runs SET status = ?, verdict = ?, handback = ?, error = ?, ended_at = ? WHERE id = ?',
    ).run(status, handback?.verdict ?? null, handback ? JSON.stringify(handback) : null, error, now(), id);
  }

  listStepRuns(taskId: number): StepRun[] {
    const rows = this.prepare(
      'SELECT id, task_id AS taskId, step_id AS stepId, member_id AS memberId, status, verdict, handback, error, version_id AS versionId, started_at AS startedAt, ended_at AS endedAt FROM step_runs WHERE task_id = ? ORDER BY id',
    ).all(taskId) as StepRunRow[];
    return rows.map((r) => ({ ...r, handback: r.handback ? JSON.parse(r.handback) : null }));
  }

  // Who did or is doing which step of a session's tasks, oldest first, without what they handed back
  listWork(sessionId: number): Pick<StepRun, 'taskId' | 'stepId' | 'memberId' | 'status' | 'startedAt'>[] {
    return this.prepare(
      'SELECT r.task_id AS taskId, r.step_id AS stepId, r.member_id AS memberId, r.status, r.started_at AS startedAt FROM step_runs r JOIN tasks t ON t.id = r.task_id WHERE t.session_id = ? ORDER BY r.task_id, r.id',
    ).all(sessionId) as Pick<StepRun, 'taskId' | 'stepId' | 'memberId' | 'status' | 'startedAt'>[];
  }

  // Keeps the project's files at a moment of a task (0 its start, else a version): as what differs from the last whole
  // snapshot of the project, or as a new whole one once that is no longer small
  private keepSnapshot(taskId: number, versionId: number, snap: Snapshot) {
    const { projectId } = this.prepare(
      'SELECT s.project_id AS projectId FROM tasks t JOIN sessions s ON s.id = t.session_id WHERE t.id = ?',
    ).get(taskId) as { projectId: number };
    const last = this.prepare('SELECT id, files FROM snapshots WHERE project_id = ? ORDER BY id DESC LIMIT 1').get(
      projectId,
    ) as { id: number; files: string } | undefined;
    // null for a file that is gone
    const changes = last ? changedFiles(JSON.parse(last.files), snap).map((f) => [f, snap[f] ?? null]) : [];
    const shared = last && changes.length <= Object.keys(snap).length / 10;
    const id = shared
      ? last.id
      : this.prepare('INSERT INTO snapshots (project_id, files) VALUES (?, ?)').run(projectId, JSON.stringify(snap))
          .lastInsertRowid;
    this.prepare(
      'INSERT OR REPLACE INTO task_snapshots (task_id, version_id, snapshot_id, changes) VALUES (?, ?, ?, ?)',
    ).run(taskId, versionId, id, shared ? JSON.stringify(Object.fromEntries(changes)) : '{}');
    if (!shared) this.dropSnapshots(projectId);
  }

  // The whole snapshots no task is read from any more, but for the newest, which the next task shares
  private dropSnapshots(projectId: number) {
    this.prepare(
      `DELETE FROM snapshots WHERE project_id = ? AND id < (SELECT MAX(id) FROM snapshots WHERE project_id = ?)
         AND NOT EXISTS (SELECT 1 FROM task_snapshots t WHERE t.snapshot_id = snapshots.id)`,
    ).run(projectId, projectId);
  }

  private readSnapshot(taskId: number, versionId: number): Snapshot {
    const row = this.prepare(
      'SELECT s.files, t.changes FROM task_snapshots t JOIN snapshots s ON s.id = t.snapshot_id WHERE t.task_id = ? AND t.version_id = ?',
    ).get(taskId, versionId) as { files: string; changes: string } | undefined;
    if (!row) return {};
    const snap = JSON.parse(row.files);
    for (const [file, hash] of Object.entries(JSON.parse(row.changes)))
      if (hash) snap[file] = hash;
      else delete snap[file];
    return snap;
  }

  writeBaseline(taskId: number, snap: Snapshot) {
    this.transact(() => this.keepSnapshot(taskId, 0, snap));
  }

  hasBaseline(taskId: number) {
    return !!this.prepare('SELECT 1 FROM task_snapshots WHERE task_id = ? AND version_id = 0').get(taskId);
  }

  readBaseline(taskId: number): Snapshot {
    return this.readSnapshot(taskId, 0);
  }

  // Only the latest version is ever compared with, so what the ones before it held is let go
  addVersion(taskId: number, files: string[], snap: Snapshot): number {
    return this.transact(() => {
      const { lastInsertRowid } = this.prepare(
        'INSERT INTO versions (task_id, files, created_at) VALUES (?, ?, ?)',
      ).run(taskId, JSON.stringify(files), now());
      this.prepare('DELETE FROM task_snapshots WHERE task_id = ? AND version_id > 0').run(taskId);
      this.keepSnapshot(taskId, Number(lastInsertRowid), snap);
      return Number(lastInsertRowid);
    });
  }

  listVersions(taskId: number): Version[] {
    return (
      this.prepare(
        'SELECT id, task_id AS taskId, files, created_at AS createdAt FROM versions WHERE task_id = ? ORDER BY id',
      ).all(taskId) as (Omit<Version, 'files'> & { files: string })[]
    ).map((r) => ({ ...r, files: JSON.parse(r.files) }));
  }

  latestVersion(taskId: number): Version | null {
    return this.listVersions(taskId).at(-1) ?? null;
  }

  // Every version of a session's tasks, oldest first, without what the files held
  listSessionVersions(sessionId: number): Version[] {
    return (
      this.prepare(
        'SELECT v.id, v.task_id AS taskId, v.files, v.created_at AS createdAt FROM versions v JOIN tasks t ON t.id = v.task_id WHERE t.session_id = ? ORDER BY v.id',
      ).all(sessionId) as (Omit<Version, 'files'> & { files: string })[]
    ).map((r) => ({ ...r, files: JSON.parse(r.files) }));
  }

  // The last undo of each task of a session, or its taking back; one that could move no file is neither
  listReverts(sessionId: number): Map<number, { at: string; undone: boolean }> {
    // SQLite reads the other columns from the row that holds the maximum
    const rows = this.prepare(
      "SELECT task_id AS taskId, at, json_extract(say, '$.code') AS code, MAX(id) FROM events WHERE session_id = ? AND kind = 'revert' AND json_array_length(say, '$.restored') > 0 GROUP BY task_id",
    ).all(sessionId) as { taskId: number; at: string; code: string }[];
    return new Map(rows.map((r) => [r.taskId, { at: r.at, undone: r.code === 'task.reverted' }]));
  }

  // What a task's last status line said, such as why it failed
  lastSay(taskId: number): Say | null {
    const row = this.prepare(
      "SELECT say FROM events WHERE task_id = ? AND kind = 'status' ORDER BY id DESC LIMIT 1",
    ).get(taskId) as { say: string } | undefined;
    return row ? JSON.parse(row.say) : null;
  }

  versionSnapshot(id: number): Snapshot {
    const row = this.prepare('SELECT task_id AS taskId FROM versions WHERE id = ?').get(id) as
      | { taskId: number }
      | undefined;
    return row ? this.readSnapshot(row.taskId, id) : {};
  }

  // A rework the user asked for after the report: recorded like a reviewer's, so the engine reruns from there
  addUserRework(taskId: number, memberId: number, target: string, text: string) {
    const id = this.startStepRun(taskId, '_user', memberId);
    this.finishStepRun(id, 'done', {
      summary: text,
      body: text,
      verdict: 'rework',
      points: [text],
      files: [],
      checks: [],
      notes: [],
      target,
    });
  }

  appendRequest(taskId: number, text: string) {
    this.prepare('UPDATE tasks SET request = request || char(10) || char(10) || ? WHERE id = ?').run(
      `More from the user: ${text}`,
      taskId,
    );
  }

  latestWorkflow(projectId: number, kind: string): { version: number; rules: Workflow; layout: unknown } | null {
    const row = this.prepare(
      'SELECT version, rules, layout FROM workflow_versions WHERE project_id = ? AND kind = ? ORDER BY version DESC LIMIT 1',
    ).get(projectId, kind) as { version: number; rules: string; layout: string | null } | undefined;
    return row
      ? { version: row.version, rules: JSON.parse(row.rules), layout: row.layout ? JSON.parse(row.layout) : null }
      : null;
  }

  // Every kind the project has a version of, in the order they were first saved
  listWorkflowKinds(projectId: number): string[] {
    const rows = this.prepare(
      'SELECT kind FROM workflow_versions WHERE project_id = ? GROUP BY kind ORDER BY MIN(id)',
    ).all(projectId) as { kind: string }[];
    return rows.map((r) => r.kind);
  }

  // Past any number a task still names too, so a deleted workflow's tasks never pass for a new one's
  nextWorkflowKind(projectId: number): string {
    const { n } = this.prepare(
      `SELECT MAX(CAST(substr(kind, 5) AS INTEGER)) AS n FROM (
         SELECT kind FROM workflow_versions WHERE project_id = ?
         UNION SELECT tasks.kind FROM tasks JOIN sessions ON sessions.id = tasks.session_id WHERE project_id = ?)
       WHERE kind LIKE 'own-%'`,
    ).get(projectId, projectId) as { n: number | null };
    return `own-${(n ?? 0) + 1}`;
  }

  deleteWorkflow(projectId: number, kind: string) {
    this.prepare('DELETE FROM workflow_versions WHERE project_id = ? AND kind = ?').run(projectId, kind);
  }

  // The base check and the insert are one transaction, so two saves from the same base cannot both land
  addWorkflowVersion(
    projectId: number,
    kind: string,
    base: number,
    rules: Workflow,
    layout: unknown,
    author: string,
    reason: string | null = null,
  ): number | null {
    return this.transact(() => {
      if ((this.latestWorkflow(projectId, kind)?.version ?? 0) !== base) return null;
      this.prepare(
        'INSERT INTO workflow_versions (project_id, kind, version, rules, layout, author, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(
        projectId,
        kind,
        base + 1,
        JSON.stringify(rules),
        layout === undefined ? null : JSON.stringify(layout),
        author,
        reason,
        now(),
      );
      return base + 1;
    });
  }

  writeTaskWorkflow(taskId: number, w: Workflow) {
    this.prepare('UPDATE tasks SET workflow = ? WHERE id = ?').run(JSON.stringify(w), taskId);
  }

  // A task left before its way was decided: the kind, the request it runs on, and the steps that follow
  settleTask(taskId: number, kind: string, request: string, w: Workflow) {
    this.prepare('UPDATE tasks SET kind = ?, request = ?, workflow = ? WHERE id = ?').run(
      kind,
      request,
      JSON.stringify(w),
      taskId,
    );
  }

  createRequest(r: Omit<PeerRequest, 'id' | 'thread'>): number {
    const { lastInsertRowid } = this.prepare(
      'INSERT INTO requests (task_id, step_id, from_member, to_role, expected, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(r.taskId, r.stepId, r.fromMember, r.toRole, r.expected, now());
    return Number(lastInsertRowid);
  }

  readRequest(id: number): PeerRequest {
    const row = this.prepare(
      'SELECT id, task_id AS taskId, step_id AS stepId, from_member AS fromMember, to_role AS toRole, expected, thread FROM requests WHERE id = ?',
    ).get(id) as (Omit<PeerRequest, 'thread'> & { thread: string }) | undefined;
    if (!row) throw new Error(`no request ${id}`);
    return { ...row, thread: JSON.parse(row.thread) };
  }

  writeThread(id: number, thread: PeerLine[]) {
    this.prepare('UPDATE requests SET thread = ? WHERE id = ?').run(JSON.stringify(thread), id);
  }

  readSetting(key: string): string | null {
    const row = this.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  writeSetting(key: string, value: string) {
    this.prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
    ).run(key, value);
  }

  deleteSetting(key: string) {
    this.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }
}
