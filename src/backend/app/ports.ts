import type { Image, Mode, Say } from '../../shared';
import type {
  AgentSession,
  Event,
  FileCount,
  FileDiff,
  Handback,
  ListedProject,
  ListedSession,
  Member,
  Message,
  PeerLine,
  PeerRequest,
  Project,
  Question,
  RunOutput,
  RunResult,
  Session,
  Snapshot,
  StepRun,
  Task,
  TaskStatus,
  Version,
} from '../domain/records';
import type { RunSpend } from '../domain/usage';
import type { Crew } from '../domain/crew';
import type { Account, AgentEngine, OpenCodeCatalog } from '../domain/providers';
import type { Step, Workflow } from '../domain/workflow';
import type { Chat } from './chat';

// What the app needs from the record, one port per kind of record; the SQLite store implements them all

interface Transactions {
  // Everything inside lands together or not at all
  transact<T>(fn: () => T): T;
}

interface ProjectRecords {
  addProject(dir: string): Project;
  listProjects(): ListedProject[];
  setMode(id: number, mode: Mode): void;
  readProject(id: number): Project;
  createSession(projectId: number): Session;
  projectOf(sessionId: number): Project;
  hasSession(id: number): boolean;
  readSession(id: number): Session;
  impact(where: { sessionId: number } | { projectId: number }): {
    sessions: number;
    tasks: number;
    events: number;
    messages: number;
  };
  deleteSession(sessionId: number): void;
  removeProject(projectId: number): void;
  listAgentTree(sessionId: number): { id: number; memberId: number; runs: number }[];
  nameSession(id: number, title: string): void;
  renameSession(id: number, title: string): void;
  listSessions(projectId: number): ListedSession[];
}

interface MemberRecords {
  seedMembers(projectId: number, defs: { key: string; nickname: string; model: string }[]): void;
  listMembers(projectId: number): Member[];
  readMember(projectId: number, key: string): Member;
  readMemberById(id: number): Member;
  addMember(projectId: number, m: Pick<Member, 'key' | 'nickname' | 'model' | 'openModel' | 'temp'>): Member;
  writeLeaving(id: number, leaving: boolean): void;
  updateMember(id: number, change: Partial<Pick<Member, 'nickname' | 'model' | 'openModel' | 'status'>>): void;
  writeConfig(id: number, config: Record<string, unknown>, change: Say): void;
  listPermissionChanges(memberId: number): { say: Say; at: string }[];
}

export interface ConversationRecords {
  addMessage(
    sessionId: number,
    author: Message['author'],
    text: string,
    questionId?: number | null,
    images?: Image[],
    taskId?: number | null,
    say?: Say | null,
  ): void;
  listMessages(sessionId: number): Message[];
  readImage(messageId: number, n: number): Image | null;
  addQuestion(q: Omit<Question, 'id' | 'answer'>): number;
  readQuestion(id: number): Question;
  listOpenQuestions(sessionId: number): Question[];
  listAnswered(taskId: number): { at: string; question: Question }[];
  listWaiting(): { id: number; sessionId: number }[];
  openQuestionIds(sessionId: number, taskId: number | null): number[];
  answerQuestion(id: number, answer: string): void;
  isGranted(sessionId: number, taskId: number | null, memberId: number, tool: string): boolean;
  addEvent(e: Omit<Event, 'id' | 'at'>): void;
  listEvents(sessionId: number, after?: number): Event[];
  listTaskEvents(taskId: number): Event[];
  // What the user said in the windows of a session's tasks, and what they were answered, after a time
  listSaid(sessionId: number, since: string): Event[];
  lastEventId(sessionId: number): number;
  // How the session's last task ended, until the user says something or a task moves on
  lastOutcome(sessionId: number): 'done' | 'failed' | null;
}

interface RunRecords {
  openAgentSession(sessionId: number, memberId: number, engine?: AgentEngine): AgentSession;
  writeAgentId(agentSessionId: number, engine: AgentEngine, id: string, model: string): void;
  // The session is kept for the handoff, but is not continued
  loseAgentSession(agentSessionId: number, engine: AgentEngine): void;
  listAgentRefs(sessionId: number, engine: AgentEngine): string[];
  startRun(agentSessionId: number, model: string, taskId?: number | null, side?: boolean, engine?: AgentEngine): number;
  finishRun(id: number, out: RunResult): void;
  listRunSpend(sessionId: number): RunSpend[];
}

interface TaskRecords {
  createTask(t: { sessionId: number; kind: string; title: string; request: string; workflow: Workflow }): Task;
  readTask(id: number): Task;
  listTasks(sessionId: number): Task[];
  // Every task of a project, newest change first, without its request and steps
  listProjectTasks(projectId: number): Omit<Task, 'request' | 'workflow'>[];
  dismissTask(id: number): number | null;
  writeTaskStatus(id: number, status: TaskStatus, stage: string, say: Say): void;
  writeTaskWorkflow(taskId: number, w: Workflow): void;
  settleTask(taskId: number, kind: string, request: string, w: Workflow): void;
  appendRequest(taskId: number, text: string): void;
  assign(taskId: number, stepId: string, memberId: number): void;
  assignee(taskId: number, stepId: string): number | null;
  startStepRun(taskId: number, stepId: string, memberId: number, versionId?: number | null): number;
  finishStepRun(id: number, status: StepRun['status'], handback: Handback | null, error?: string | null): void;
  listStepRuns(taskId: number): StepRun[];
  listWork(sessionId: number): Pick<StepRun, 'taskId' | 'stepId' | 'memberId' | 'status' | 'startedAt'>[];
  addUserRework(taskId: number, memberId: number, target: string, text: string): void;
  writeBaseline(taskId: number, snap: Snapshot): void;
  // Empty for a task whose start was never kept
  readBaseline(taskId: number): Snapshot;
  hasBaseline(taskId: number): boolean;
  addVersion(taskId: number, files: string[], snap: Snapshot): number;
  listVersions(taskId: number): Version[];
  latestVersion(taskId: number): Version | null;
  listSessionVersions(sessionId: number): Version[];
  listReverts(sessionId: number): Map<number, { at: string; undone: boolean }>;
  lastSay(taskId: number): Say | null;
  // Kept for a task's latest version only, and empty for any other
  versionSnapshot(id: number): Snapshot;
  createRequest(r: Omit<PeerRequest, 'id' | 'thread'>): number;
  readRequest(id: number): PeerRequest;
  writeThread(id: number, thread: PeerLine[]): void;
}

interface WorkflowRecords {
  latestWorkflow(projectId: number, kind: string): { version: number; rules: Workflow; layout: unknown } | null;
  listWorkflowKinds(projectId: number): string[];
  // A name no workflow or task of the project has had, own-<n>
  nextWorkflowKind(projectId: number): string;
  deleteWorkflow(projectId: number, kind: string): void;
  // null when another version was saved after base
  addWorkflowVersion(
    projectId: number,
    kind: string,
    base: number,
    rules: Workflow,
    layout: unknown,
    author: string,
    reason?: string | null,
  ): number | null;
}

export interface SettingRecords {
  readSetting(key: string): string | null;
  writeSetting(key: string, value: string): void;
  deleteSetting(key: string): void;
}

export type Records = Transactions &
  ProjectRecords &
  MemberRecords &
  ConversationRecords &
  RunRecords &
  TaskRecords &
  WorkflowRecords &
  SettingRecords;

// What a member may run: allowed with its input, or refused with a reason the member reads
export type ToolGate = (
  tool: string,
  input: Record<string, unknown>,
) => Promise<{ behavior: 'allow'; updatedInput: Record<string, unknown> } | { behavior: 'deny'; message: string }>;
// A tool server for a run: a command from the crew's mcp.json, or one served inside the app
export type ToolServer = object;

export type AgentInput = {
  cwd: string;
  model: string;
  system: string;
  resume?: string | null;
  // Continue a copy of the resumed session, leaving the original as it was
  fork?: boolean;
  canUseTool: ToolGate;
  mcpServers?: Record<string, ToolServer>;
  // A JSON schema the run's final answer must match; the match comes back as structured
  schema?: Record<string, unknown>;
  onText?: (delta: string) => void;
  // Each tool call as it is made, the read-only ones the guard never sees included
  onTool?: (tool: string, input: Record<string, unknown>) => void;
  // Called once per answered turn, so a message said mid-run gets its own reply; more says another is still to be answered
  onReply?: (text: string, more: boolean) => void;
};

// One agent's turn, from the first prompt to its result; more can be said to it while it works
export interface AgentRun {
  // The session this run is on, known from the start when resumed and once it begins otherwise
  readonly sessionRef: string | null;
  readonly model: string;
  run(prompt: string, images?: Image[]): Promise<RunOutput>;
  say(text: string, images?: Image[]): boolean;
  stop(): Promise<void>;
}

export interface Agent {
  start(input: AgentInput): AgentRun;
  // Who the service answers as with this key, or with the computer's own login when there is none
  check(key: string | null): Promise<Account>;
}

export interface LocalAgent extends Pick<Agent, 'start'> {
  models(selected?: string): Promise<OpenCodeCatalog>;
  check(model: string): Promise<Account>;
  // Takes the sessions of a deleted crew session out of the engine's own history
  forget(cwd: string, sessions: string[]): Promise<void>;
}

// Saved credentials, unreadable to anyone who copies the record file
export interface Secrets {
  read(name: string): string | null;
  write(name: string, value: string): void;
  remove(name: string): void;
}

// The project folder and the crew's output folders on disk
export interface Files {
  // Every file's content hash under a folder, taken without holding up anything else
  snapshot(dir: string): Promise<Snapshot>;
  // Drops what is remembered of a folder's files
  forget(dir: string): void;
  // The hashes of these files and folders, keyed relative to root; a path that does not exist is left out
  hashes(root: string, paths: string[]): Promise<Snapshot>;
  // The path as the disk resolves it, so a link or a different spelling still names the same file
  realPath(p: string): string;
  ensureDir(dir: string): string;
  // A text file's contents, or '' when it does not exist
  readText(file: string): string;
  // Writes the whole file, making its folder first
  writeText(file: string, text: string): void;
  // The names of the files directly in a folder, or none when it does not exist
  listFiles(dir: string): string[];
  remove(file: string): void;
}

// A task's starting point and each version kept as commits, where the folder is a git repository
export interface Versions {
  // false when the folder is not in a git repository
  mark(dir: string, taskId: number, name: string): Promise<boolean>;
  // The names kept for each of these tasks (base, version-N); none outside a repository
  kept(dir: string, taskIds: number[]): Promise<Map<number, string[]>>;
  diff(dir: string, taskId: number, from: string, to: string, files: string[]): Promise<FileDiff[]>;
  // The files' status and changed lines without what they read, for a list of them
  count(dir: string, taskId: number, from: string, to: string, files: string[]): Promise<FileCount[]>;
  forget(dir: string, taskIds: number[]): Promise<void>;
  // Puts the files back as from holds them, leaving any that no longer read as to holds them; the index and HEAD stay
  restore(
    dir: string,
    taskId: number,
    from: string,
    to: string,
    files: string[],
  ): Promise<{ restored: string[]; kept: string[] }>;
  // The commit HEAD points to; null outside a repository
  head(dir: string): Promise<string | null>;
}

// The tool servers that reach back into the app: the interpreter's, a member's inside a task, and the app's own
export interface ToolServers {
  secretary(sessionId: number): Promise<ToolServer>;
  member(task: Task, step: Step, member: Member): Promise<ToolServer>;
  app(sessionId: number): Promise<ToolServer>;
  librarian(sessionId: number): Promise<ToolServer>;
}

// What the window and the system hear about: a changed record, streamed words, what a member is doing this moment, a
// screen to show, a notice, being busy
export type Feed = (
  channel: 'changed' | 'stream' | 'activity' | 'navigate' | 'notify' | 'busy',
  payload: unknown,
) => void;
// Where members' own files go, and the files no member may touch
export type Paths = { output: string; protected: string[] };

export type Ports = {
  records: Records;
  agent: Agent;
  localAgent: LocalAgent;
  secrets: Secrets;
  files: Files;
  versions: Versions;
  crew: Crew;
  emit: Feed;
  paths: Paths;
  // Built once the hub exists, since the servers call back into it
  tools: (chat: Chat) => ToolServers;
};
