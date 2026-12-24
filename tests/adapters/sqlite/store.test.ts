import { expect, test } from 'vitest';
import { CREW, makeScratch, openChat, openScratch } from '../../support';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../../../src/backend/adapters/sqlite/migrations';
import { Store } from '../../../src/backend/adapters/sqlite/store';
import { usage as sumUsage } from '../../../src/backend/domain/usage';

test("a resumed Claude session reports running totals, so usage counts only each run's own share", () => {
  const { store, project } = openScratch();
  const p = store.addProject(project);
  const s = store.createSession(p.id);
  store.seedMembers(p.id, [{ key: 'coder', nickname: '지안', model: 'sonnet' }]);
  const agent = store.openAgentSession(s.id, store.readMember(p.id, 'coder').id).id;
  const run = (model: string, costUsd: number, inputTokens: number, side = false) =>
    store.finishRun(store.startRun(agent, model, null, side), {
      status: 'done',
      usage: { turns: 1, inputTokens, outputTokens: 0, costUsd },
    });
  run('sonnet', 0.01, 10);
  run('sonnet', 0.03, 30);
  // A side question on a copy adds its own share but is not the session's own report
  run('sonnet', 0.04, 40, true);
  // Cut before its result: it reported nothing
  run('sonnet', 0, 0);
  run('sonnet', 0.06, 60);
  // A model change starts a fresh session, and coming back starts another
  run('opus', 0.02, 20);
  run('sonnet', 0.01, 10);
  const usage = Object.fromEntries(
    sumUsage(store.listRunSpend(s.id)).map((u) => [u.model, [u.runs, u.inputTokens, +u.costUsd.toFixed(4)]]),
  );
  expect(usage).toEqual({ sonnet: [6, 80, 0.08], opus: [1, 20, 0.02] });
});

test('OpenCode keeps its own session and per-run totals when switching engines', () => {
  const { store, project } = openScratch();
  const p = store.addProject(project);
  const s = store.createSession(p.id);
  store.seedMembers(p.id, [{ key: 'coder', nickname: 'Coder', model: 'sonnet' }]);
  const member = store.readMember(p.id, 'coder');
  const agent = store.openAgentSession(s.id, member.id).id;
  store.writeAgentId(agent, 'claude', 'claude-session', 'sonnet');
  store.writeAgentId(agent, 'opencode', 'opencode-session', 'local');
  expect(store.openAgentSession(s.id, member.id)).toMatchObject({ sessionRef: 'claude-session', model: 'sonnet' });
  expect(store.openAgentSession(s.id, member.id, 'opencode')).toMatchObject({
    sessionRef: 'opencode-session',
    model: 'local',
  });
  expect(store.listAgentRefs(s.id, 'opencode')).toEqual(['opencode-session']);
  // A lost session is kept for the handoff but not continued
  store.loseAgentSession(agent, 'opencode');
  expect(store.openAgentSession(s.id, member.id, 'opencode')).toMatchObject({
    sessionRef: 'opencode-session',
    model: null,
  });
  store.writeAgentId(agent, 'opencode', 'opencode-session', 'local');

  const spend = (model: string, inputTokens: number, engine: 'opencode' | 'claude') =>
    store.finishRun(store.startRun(agent, model, null, false, engine), {
      status: 'done',
      usage: { turns: 1, inputTokens, outputTokens: 0, costUsd: 0 },
    });
  spend('sonnet', 10, 'claude');
  spend('local', 20, 'opencode');
  spend('local', 25, 'opencode');
  spend('sonnet', 35, 'claude');
  expect(Object.fromEntries(sumUsage(store.listRunSpend(s.id)).map((u) => [u.model, u.inputTokens]))).toEqual({
    sonnet: 35,
    local: 45,
  });
});

test("a failed task's card is dismissed in the record, and the task itself stays", () => {
  const { store, project } = openScratch();
  const p = store.addProject(project);
  const s = store.createSession(p.id);
  const task = store.createTask({
    sessionId: s.id,
    kind: 'code',
    title: '이쁘게 만들기',
    request: 'r',
    workflow: CREW.shipped[0],
  });
  expect(store.listTasks(s.id)[0].dismissed).toBe(false);
  expect(store.dismissTask(task.id)).toBe(s.id);
  expect(store.listTasks(s.id)[0].dismissed).toBe(true);
  // The card alone goes: the record keeps the task, so its log and report stay reachable
  expect(store.readTask(task.id).title).toBe('이쁘게 만들기');
});

test('the session list says which session waits on the user or works, newest talk first', () => {
  const { store, p, s: first } = openChat();
  const second = store.createSession(p.id);
  const third = store.createSession(p.id);
  const states = () => store.listSessions(p.id).map((x) => [x.id, x.state]);
  expect(states()).toEqual([
    [third.id, null],
    [second.id, null],
    [first.id, null],
  ]);
  const [workflow] = CREW.workflows;
  const task = store.createTask({ sessionId: second.id, kind: 'code', title: 't', request: 'r', workflow });
  const card = {
    sessionId: first.id,
    taskId: null,
    kind: 'choice',
    say: { code: 'x' },
    options: ['a'],
    payload: {},
  } as const;
  const id = store.addQuestion({ ...card, options: [...card.options] });
  // Moved past the others' start, since sessions made in one instant would tie
  store.db.exec(`UPDATE sessions SET created_at = '2026-01-01T00:00:00.000Z'`);
  store.addMessage(first.id, 'secretary', '', id);
  expect(states()).toEqual([
    [first.id, 'waiting'],
    [third.id, null],
    [second.id, 'working'],
  ]);
  expect(store.listWaiting()).toEqual([{ id, sessionId: first.id }]);
  store.answerQuestion(id, 'a');
  expect(store.listWaiting()).toEqual([]);
  store.writeTaskStatus(task.id, 'done', '', { code: 'task.done', title: 't' });
  expect(store.listSessions(p.id).every((x) => x.state === null)).toBe(true);
});

test('a record from before snapshots were shared opens with every task as it was, and only its last version compared with', () => {
  const { db, project } = makeScratch();
  const old = new DatabaseSync(db);
  // The record as the app before this one left it
  for (const sql of MIGRATIONS.slice(0, 5)) old.exec(sql);
  old.exec('PRAGMA user_version = 5');
  old.prepare("INSERT INTO projects (path, name, added_at) VALUES (?, 'demo', '')").run(project);
  old.exec("INSERT INTO sessions (project_id, number, created_at) VALUES (1, 1, '')");
  const task = old.prepare(
    "INSERT INTO tasks (session_id, kind, title, request, workflow, status, baseline, created_at, updated_at) VALUES (1, 'code', ?, 'r', '{}', 'done', ?, 'then', 'later')",
  );
  task.run('one', '{"a.js":"a0","b.js":"b0"}');
  task.run('two', '{}');
  const version = old.prepare("INSERT INTO versions (task_id, files, snapshot, created_at) VALUES (1, ?, ?, 'at')");
  version.run('["a.js"]', '{"a.js":"a1","b.js":"b0"}');
  version.run('["a.js","b.js"]', '{"a.js":"a2"}');
  old.close();

  const store = new Store(db);
  // The record as it was stays beside it, since the older app cannot read the new one
  const kept = new DatabaseSync(`${db}.v5.bak`);
  expect(kept.prepare('SELECT title, baseline FROM tasks ORDER BY id').all()).toEqual([
    { title: 'one', baseline: '{"a.js":"a0","b.js":"b0"}' },
    { title: 'two', baseline: '{}' },
  ]);
  kept.close();
  expect(store.listTasks(1).map((t) => [t.id, t.title, t.createdAt, t.updatedAt])).toEqual([
    [1, 'one', 'then', 'later'],
    [2, 'two', 'then', 'later'],
  ]);
  expect([store.readBaseline(1), store.readBaseline(2)]).toEqual([{ 'a.js': 'a0', 'b.js': 'b0' }, {}]);
  expect([store.hasBaseline(1), store.hasBaseline(2)]).toEqual([true, true]);
  expect(store.listVersions(1).map((v) => [v.id, v.files])).toEqual([
    [1, ['a.js']],
    [2, ['a.js', 'b.js']],
  ]);
  expect([store.versionSnapshot(1), store.versionSnapshot(2)]).toEqual([{}, { 'a.js': 'a2' }]);
  // A version made now takes the place of the one before it
  const next = store.addVersion(1, ['a.js'], { 'a.js': 'a3' });
  expect([store.versionSnapshot(2), store.versionSnapshot(next)]).toEqual([{}, { 'a.js': 'a3' }]);
  store.removeProject(1);
  expect(store.db.prepare('SELECT COUNT(*) AS n FROM snapshots').get()).toEqual({ n: 0 });
});

test('a big project is kept whole once, however many tasks and versions follow, and goes with its last task', () => {
  const { store, project } = openScratch();
  const p = store.addProject(project);
  const s = store.createSession(p.id);
  const now: Record<string, string> = Object.fromEntries(
    Array.from({ length: 400 }, (_, i) => [`src/${i}.js`, 'f'.repeat(40)]),
  );
  const whole = () => (store.db.prepare('SELECT COUNT(*) AS n FROM snapshots').get() as { n: number }).n;
  const kept = [];
  for (let i = 0; i < 10; i++) {
    const { id } = store.createTask({
      sessionId: s.id,
      kind: 'code',
      title: 't',
      request: 'r',
      workflow: { kind: 'code', label: '', use: '', steps: [] },
    });
    store.writeBaseline(id, now);
    const start = { ...now };
    store.addVersion(id, [], { ...now, 'src/0.js': 'passing' });
    now[`src/${i}.js`] = `t${i}`;
    delete now[`src/${100 + i}.js`];
    now[`src/new-${i}.js`] = 'new';
    kept.push({ id, start, version: store.addVersion(id, [], now), end: { ...now } });
  }
  expect(whole()).toBe(1);
  for (const k of kept) expect([store.readBaseline(k.id), store.versionSnapshot(k.version)]).toEqual([k.start, k.end]);

  // Another branch is another project to look at: it is kept whole too, and the first one still answers
  const elsewhere = Object.fromEntries(Object.keys(now).map((f) => [f, 'other']));
  store.writeBaseline(kept[9].id, elsewhere);
  expect(whole()).toBe(2);
  expect([store.readBaseline(kept[9].id), store.readBaseline(kept[0].id)]).toEqual([elsewhere, kept[0].start]);
  store.deleteSession(s.id);
  expect(whole()).toBe(1);
});
