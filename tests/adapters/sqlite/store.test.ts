import { expect, test } from 'vitest';
import { CREW, openScratch } from '../../support';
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
