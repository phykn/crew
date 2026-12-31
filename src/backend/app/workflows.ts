import type { Chat } from './chat';
import type { Author } from '../domain/wiki';
import { type Scope, validateWorkflow, Workflow } from '../domain/workflow';

type Saving = {
  projectId: number;
  kind: string;
  base: number;
  rules: unknown;
  layout?: unknown;
  by: Author;
  scope: Scope;
  taskId?: number;
  // Why, kept with the version
  reason?: string;
};

// Longest a workflow's name may be, so it fits its picker
const LONGEST = 40;

// The shipped workflows, kept as samples a project may change, and the ones saved in each project
export class Workflows {
  constructor(public chat: Chat) {}

  get shipped(): Workflow[] {
    return this.chat.crew.workflows;
  }

  // Every workflow a project can run whole: its saved ones, then the samples
  list(projectId: number) {
    const own = this.chat.store
      .listWorkflowKinds(projectId)
      .filter((kind) => !this.sample(kind))
      .map((kind) => this.current(projectId, kind).rules);
    return [...own, ...this.shipped].map((w) => ({
      kind: w.kind,
      label: w.label,
      use: w.use,
      sample: this.sample(w.kind),
    }));
  }

  has(projectId: number, kind: string) {
    return this.list(projectId).some((w) => w.kind === kind);
  }

  private sample(kind: string) {
    return this.shipped.some((w) => w.kind === kind);
  }

  // The rules a project runs for a kind: its latest saved version, or the shipped one as version 0
  current(projectId: number, kind: string) {
    const saved = this.chat.store.latestWorkflow(projectId, kind);
    if (saved) return saved;
    const shipped = this.shipped.find((w) => w.kind === kind);
    if (!shipped) throw new Error(`no workflow ${kind}`);
    return { version: 0, rules: shipped, layout: null };
  }

  // The same with the shipped rules beside them while they differ, so either can be gone back to
  read(projectId: number, kind: string) {
    const now = this.current(projectId, kind);
    const shipped = this.shipped.find((w) => w.kind === kind);
    // Read through the schema, so a default written out is no difference
    const same = shipped && JSON.stringify(Workflow.parse(shipped)) === JSON.stringify(Workflow.parse(now.rules));
    return { ...now, shipped: shipped && !same ? shipped : null };
  }

  // A workflow of the project's own, from the steps given or those a task ran
  create(o: {
    projectId: number;
    label: string;
    use?: string;
    from: { steps: unknown } | { taskId: number };
    layout?: unknown;
    by: Author;
    reason?: string;
  }) {
    const { store } = this.chat;
    const kind = store.nextWorkflowKind(o.projectId);
    let steps: unknown;
    if ('taskId' in o.from) {
      const { taskId } = o.from;
      const task = store.listProjectTasks(o.projectId).find((t) => t.id === taskId);
      if (!task) return { ok: false as const, problems: [{ code: 'wf.noTask' }] };
      steps = store.readTask(taskId).workflow.steps;
    } else steps = o.from.steps;
    const rules = { kind, label: o.label, use: o.use?.trim() || o.label.trim(), steps };
    const r = this.put({ ...o, kind, base: 0, rules, scope: 'future' });
    return r.ok ? { ...r, kind } : r;
  }

  // A sample stays: the checks the app adds are taken from them. Tasks keep the steps they started with
  remove(projectId: number, kind: string) {
    if (this.sample(kind) || !this.has(projectId, kind)) return false;
    this.chat.store.deleteWorkflow(projectId, kind);
    this.chat.emit('changed', { topic: 'workflows' });
    return true;
  }

  // Changes a workflow the project has
  save(o: Saving) {
    if (!this.has(o.projectId, o.kind)) return { ok: false as const, problems: [{ code: 'wf.gone' }] };
    return this.put(o);
  }

  // One place for the editor's and the interpreter's changes, so both make the same kind of version
  private put(o: Saving) {
    const { store, emit } = this.chat;
    const parsed = Workflow.safeParse(o.rules);
    if (!parsed.success)
      return {
        ok: false as const,
        problems: parsed.error.issues.map((i) => ({ code: 'wf.schema', text: `${i.path.join('.')}: ${i.message}` })),
      };
    const rules = { ...parsed.data, kind: o.kind, label: parsed.data.label.trim() };
    if (!this.sample(o.kind)) {
      const same = (w: { kind: string; label: string }) => w.kind !== o.kind && w.label === rules.label;
      if (!rules.label) return { ok: false as const, problems: [{ code: 'wf.noName' }] };
      if (rules.label.length > LONGEST)
        return { ok: false as const, problems: [{ code: 'wf.longName', max: LONGEST }] };
      if (this.list(o.projectId).some(same))
        return { ok: false as const, problems: [{ code: 'wf.sameName', label: rules.label }] };
    }
    const keys = store
      .listMembers(o.projectId)
      .filter((m) => m.status === 'hired')
      .map((m) => m.key);
    const problems = validateWorkflow(rules, keys);
    // A broken edit is refused whole, so the last valid version stays in force
    if (problems.length) return { ok: false as const, problems };
    if (o.scope !== 'future' && !o.taskId) return { ok: false as const, problems: [{ code: 'wf.noTask' }] };
    // A rule for one task applies only to a task of this project and kind
    if (o.scope !== 'future' && !this.ownTask(o.projectId, o.kind, o.taskId!))
      return { ok: false as const, problems: [{ code: 'wf.notHere', kind: o.kind, task: o.taskId }] };
    const stale = store.transact(() => {
      if (o.scope !== 'once') {
        const version = store.addWorkflowVersion(o.projectId, o.kind, o.base, rules, o.layout, o.by.name, o.reason);
        if (version === null) return true;
      }
      if (o.taskId && o.scope !== 'future') store.writeTaskWorkflow(o.taskId, rules);
      return false;
    });
    if (stale)
      return {
        ok: false as const,
        problems: [{ code: 'wf.stale', base: o.base }],
      };
    emit('changed', { topic: 'workflows' });
    return { ok: true as const, version: this.current(o.projectId, o.kind).version };
  }

  ownTask(projectId: number, kind: string, taskId: number) {
    const { store } = this.chat;
    return store
      .listSessions(projectId)
      .some((s) => store.listTasks(s.id).some((t) => t.id === taskId && t.kind === kind));
  }
}
