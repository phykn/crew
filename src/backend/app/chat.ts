import type { Image, Mode, Say } from '../../shared';
import type { Crew } from '../domain/crew';
import { failure } from '../domain/failure';
import { ENDED } from '../domain/task';
import type { Agent, Feed, Files, LocalAgent, Paths, Ports, Records, Secrets, ToolServers, Versions } from './ports';
import { Connections } from './connections';
import { Questions } from './questions';
import { Requests } from './requests';
import { Members } from './members';
import { Runs } from './runs';
import { Tasks } from './tasks';
import { Talk } from './talk';
import { Wiki } from './wiki';
import { Librarian } from './librarian';
import { Workflows } from './workflows';
// The hub of one app: the user's conversation with the interpreter, and the parts the crew works through
export class Chat {
  readonly questions: Questions;
  readonly requests: Requests;
  readonly wiki: Wiki;
  readonly librarian: Librarian;
  readonly members: Members;
  readonly runs: Runs;
  readonly workflows: Workflows;
  readonly tasks: Tasks;
  readonly talk: Talk;

  readonly store: Records;
  readonly agent: Agent;
  readonly localAgent: LocalAgent;
  readonly secrets: Secrets;
  readonly connections: Connections;
  readonly files: Files;
  readonly versions: Versions;
  readonly crew: Crew;
  readonly emit: Feed;
  readonly paths: Paths;
  readonly tools: ToolServers;

  constructor(ports: Ports) {
    this.store = ports.records;
    this.agent = ports.agent;
    this.localAgent = ports.localAgent;
    this.secrets = ports.secrets;
    this.files = ports.files;
    this.versions = ports.versions;
    this.crew = ports.crew;
    this.emit = ports.emit;
    this.paths = ports.paths;
    const { store, emit } = this;
    this.questions = new Questions(store, emit);
    this.requests = new Requests(this);
    this.wiki = new Wiki(store, this.files);
    this.librarian = new Librarian(this);
    this.members = new Members(this);
    this.runs = new Runs(this);
    this.workflows = new Workflows(this);
    this.tasks = new Tasks(this);
    this.talk = new Talk(this);
    this.connections = new Connections(this);
    this.tools = ports.tools(this);
  }

  async send(sessionId: number, text: string, images: Image[] = []) {
    this.store.addMessage(sessionId, 'user', text, null, images);
    this.tasks.heard(sessionId);
    const name = text.replace(/\s+/g, ' ').trim();
    // Long enough to tell sessions apart; each screen cuts it to the room it has
    if (name) this.store.nameSession(sessionId, name.length > 80 ? `${name.slice(0, 80)}…` : name);
    this.emit('changed', { topic: 'sessions' });
    this.emit('changed', { topic: 'messages', sessionId });
    // Words said while the interpreter's own card is open are its answer, and that answer goes on with them
    if (this.questions.settleWith(sessionId, images.length ? null : text)) return;
    await this.tell(sessionId, text, images);
  }

  // What went unanswered, asked again: a task's report, or what the user last said, whose message stays the one it is
  async retry(sessionId: number) {
    const messages = this.store.listMessages(sessionId);
    const failed = messages.at(-1);
    // A restart's line may name a task too, but what it asks to be sent again is the user's words
    if (failed?.say && failed.taskId && failed.say.code !== 'chat.restarted') {
      // A task going again since then tells its own end
      if (ENDED.includes(this.store.readTask(failed.taskId).status)) return this.tasks.tellAgain(failed.taskId);
      return this.emit('stream', { sessionId, done: true });
    }
    const last = messages.findLast((m) => m.author === 'user');
    if (!last) return;
    const images = Array.from({ length: last.imageCount }, (_, n) => this.store.readImage(last.id, n)!);
    await this.tell(sessionId, last.text, images);
  }

  // Hands the interpreter something to answer in the chat: the user's words, which join an answer under way, or a task's
  // result, which waits for a run of its own so the reply under it is the report
  async tell(sessionId: number, text: string, images: Image[] = [], taskId: number | null = null) {
    const { store } = this;
    const heard = this.heardAt(sessionId);
    if (taskId === null && this.runs.live(sessionId)?.say(this.withNews(sessionId, text), images)) return;
    this.heard.set(sessionId, heard);
    // Only the first reply is the report; words said meanwhile get answers of their own
    let about = taskId;
    let more = false;
    try {
      const member = store.readMember(store.projectOf(sessionId).id, 'interpreter');
      const out = await this.runs.run(member, sessionId, null, () => this.withNews(sessionId, text), {
        images,
        mcpServers: { crew: await this.tools.secretary(sessionId) },
        // A report waiting its turn is dropped with its session
        alive: () => store.hasSession(sessionId),
        onText: (delta) => this.emit('stream', { sessionId, delta }),
        onReply: (reply, left) => {
          this.post(sessionId, reply, about);
          about = null;
          more = left;
          // A message said mid-run is still to be answered, so the chat keeps showing the interpreter at it
          if (more) this.emit('stream', { sessionId, delta: '' });
        },
      });
      if (out.status !== 'done') {
        this.heard.set(sessionId, heard);
        // What the user already read stays, above the line that says why it ends there
        if (out.text && store.hasSession(sessionId)) store.addMessage(sessionId, 'secretary', out.text);
        this.unsaid(sessionId, about, failure(out));
      } else if (more) this.emit('stream', { sessionId, done: true });
    } catch (err) {
      // Without a message the chat would show the interpreter answering forever
      const error = err instanceof Error ? err.message : String(err);
      this.unsaid(sessionId, about, failure({ status: 'failed', error }));
    }
    // A card the interpreter left open, as when its answer was stopped, has no one waiting for it any more
    for (const id of store.openQuestionIds(sessionId, null)) this.questions.cancel(id);
  }

  // Why no answer came; one that was to be a report names its task
  private unsaid(sessionId: number, taskId: number | null, why: Say) {
    const about = taskId !== null && this.store.hasSession(sessionId) ? this.store.readTask(taskId).title : null;
    this.post(sessionId, '', taskId, about === null ? why : { ...why, about });
  }

  // When each session's interpreter last heard which tasks the user undid; after a restart, its last answer says
  private heard = new Map<number, string>();

  private heardAt(sessionId: number) {
    const answered = () =>
      this.store.listMessages(sessionId).findLast((m) => m.author === 'secretary' && m.text)?.createdAt ?? '';
    return this.heard.get(sessionId) ?? answered();
  }

  // An undo the interpreter has not heard of would leave it talking about work that is not there
  private withNews(sessionId: number, text: string) {
    const { store } = this;
    const since = this.heardAt(sessionId);
    this.heard.set(sessionId, new Date().toISOString());
    const news = [...store.listReverts(sessionId)].flatMap(([taskId, { at, undone }]) => {
      if (at <= since) return [];
      const name = `task #${taskId} "${store.readTask(taskId).title}"`;
      return undone
        ? `[App] The user undid ${name}: its files are back as they were before it.`
        : `[App] The user took the undo of ${name} back: its files hold its work again.`;
    });
    // Words said to a task's own window never pass the interpreter, who would otherwise report as if they were not there
    const said = store.listSaid(sessionId, since).flatMap(({ taskId, say }) => {
      const at = `in the window of task #${taskId}`;
      if (say.code === 'task.said') return `[App] The user said ${at}: ${say.text}`;
      return say.code === 'task.answered' ? `[App] They were answered ${at}: ${say.text}` : [];
    });
    return [...news, ...said, text].join('\n\n');
  }

  // The interpreter's words in the chat: the message, the end of its stream, and a refresh
  post(sessionId: number, text: string, taskId: number | null = null, say: Say | null = null) {
    // A session deleted while the interpreter was answering has nowhere to take the words
    if (!this.store.hasSession(sessionId)) return;
    this.store.addMessage(sessionId, 'secretary', text, null, [], taskId, say);
    this.emit('stream', { sessionId, done: true });
    this.emit('changed', { topic: 'messages', sessionId });
    this.emit('notify', { sessionId, text, say });
  }

  // A folder becomes a project with its own crew
  addProject(dir: string) {
    const project = this.store.addProject(dir);
    this.members.seed(project.id);
    this.wiki.prepare(project.id);
    this.emit('changed', { topic: 'projects' });
    return project;
  }

  setMode(projectId: number, mode: Mode) {
    this.store.setMode(projectId, mode);
    this.emit('changed', { topic: 'projects' });
  }

  // A fresh session on the same project and crew (New session, /clear): the interpreter starts without context and older sessions' tasks go on
  createSession(projectId: number) {
    const session = this.store.createSession(projectId);
    this.emit('changed', { topic: 'sessions' });
    return session;
  }

  renameSession(sessionId: number, title: string) {
    this.store.renameSession(sessionId, title);
    this.emit('changed', { topic: 'sessions' });
  }

  // A deleted session's work stops first, so nothing keeps writing for a record that is gone
  deleteSession(sessionId: number) {
    const tasks = this.store.listTasks(sessionId);
    for (const t of tasks) this.tasks.drop(t.id);
    const folder = this.store.projectOf(sessionId).path;
    // A start or a last version still being kept would leave its refs behind
    void Promise.allSettled(tasks.flatMap((t) => [this.tasks.starting.get(t.id), this.tasks.closing.get(t.id)])).then(
      () =>
        this.versions.forget(
          folder,
          tasks.map((t) => t.id),
        ),
    );
    this.runs.live(sessionId)?.stop();
    void this.localAgent.forget(this.store.projectOf(sessionId).path, this.store.listAgentRefs(sessionId, 'opencode'));
    this.store.deleteSession(sessionId);
    this.emit('changed', { topic: 'sessions' });
  }

  removeProject(projectId: number) {
    for (const s of this.store.listSessions(projectId)) this.deleteSession(s.id);
    this.files.forget(this.store.readProject(projectId).path);
    this.store.removeProject(projectId);
    this.runs.locks.delete(projectId);
    this.emit('changed', { topic: 'projects' });
  }
}
