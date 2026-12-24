import { expect, test } from 'vitest';
import { never, openChat } from '../support';

test('rule versions: broken or stale saves are refused, and each scope reaches only its tasks', () => {
  const { store, chat, p, s } = openChat({ 지휘: [never, never, never] });
  const base = chat.workflows.current(p.id, 'code');
  const save = (rules: unknown, o: { base?: number; scope?: 'future' | 'current' | 'once'; taskId?: number } = {}) =>
    chat.workflows.save({
      projectId: p.id,
      kind: 'code',
      base: o.base ?? chat.workflows.current(p.id, 'code').version,
      rules,
      by: { name: 'test' },
      scope: o.scope ?? 'future',
      taskId: o.taskId,
    });
  const withDocs = {
    ...base.rules,
    steps: [
      ...base.rules.steps,
      {
        id: 'docs',
        role: 'researcher',
        label: '문서 확인',
        does: '문서 확인',
        after: ['develop'],
        verdict: true,
        rework: 'develop',
      },
    ],
  };
  const ids = (taskId: number) => store.readTask(taskId).workflow.steps.map((x) => x.id);

  const cyclic = {
    ...base.rules,
    steps: base.rules.steps.map((x) => (x.id === 'plan' ? { ...x, after: ['test'] } : x)),
  };
  expect(save(cyclic)).toMatchObject({ ok: false, problems: [{ code: 'wf.cycle' }] });
  const dangling = {
    ...base.rules,
    steps: [...base.rules.steps, { id: 'x', role: 'tester', label: 'x', does: 'x', after: ['nope'] }],
  };
  expect(save(dangling).ok).toBe(false);
  expect(chat.workflows.current(p.id, 'code').version).toBe(0);

  const running = chat.tasks.start(s.id, 'code', '진행 중', 'r');
  expect(save(withDocs)).toEqual({ ok: true, version: 1 });
  // Saved from version 0 again: it would overwrite version 1, so it is refused
  expect(save(base.rules, { base: 0 }).ok).toBe(false);
  expect(ids(running.id)).not.toContain('docs');
  expect(ids(chat.tasks.start(s.id, 'code', '새 업무', 'r').id)).toContain('docs');

  const lean = {
    ...base.rules,
    steps: base.rules.steps
      .filter((x) => x.id !== 'plan_review')
      .map((x) => ({
        ...x,
        after: x.after.filter((a) => a !== 'plan_review').concat(x.id === 'develop' ? ['plan'] : []),
      })),
  };
  expect(save(lean, { scope: 'once', taskId: running.id }).ok).toBe(true);
  expect(ids(running.id)).not.toContain('plan_review');
  expect(chat.workflows.current(p.id, 'code').version).toBe(1);
  expect(save(base.rules, { scope: 'current', taskId: running.id })).toEqual({ ok: true, version: 2 });
  expect(ids(running.id)).toContain('plan_review');
});

test('a step that says nothing to do is refused by name, while a version saved with one before still reads', () => {
  const { store, chat, p } = openChat();
  const { rules } = chat.workflows.current(p.id, 'code');
  const blank = { ...rules, steps: rules.steps.map((x) => (x.id === 'test' ? { ...x, does: ' \n' } : x)) };
  const save = (rules: unknown, base: number) =>
    chat.workflows.save({ projectId: p.id, kind: 'code', base, rules, by: { name: 'test' }, scope: 'future' });
  expect(save(blank, 0)).toEqual({ ok: false, problems: [{ code: 'wf.noDoes', id: 'test', step: '시험' }] });

  store.addWorkflowVersion(p.id, 'code', 0, blank, null, 'test');
  expect(chat.workflows.current(p.id, 'code')).toMatchObject({ version: 1, rules: blank });
  expect(save(blank, 1).ok).toBe(false);
  expect(save(rules, 1)).toEqual({ ok: true, version: 2 });
});

test('the shipped rules come along while the saved ones differ, so they can be put back as a version of their own', () => {
  const { chat, p } = openChat();
  const read = () => chat.workflows.read(p.id, 'code');
  expect(read()).toMatchObject({ version: 0, shipped: null });
  const { rules } = read();
  const changed = { ...rules, steps: rules.steps.map((x) => (x.id === 'test' ? { ...x, loops: 5 } : x)) };
  const save = (rules: unknown, reason?: string) =>
    chat.workflows.save({
      projectId: p.id,
      kind: 'code',
      base: read().version,
      rules,
      by: { name: 'test' },
      scope: 'future',
      reason,
    });
  save(changed);
  expect(read()).toMatchObject({ version: 1, shipped: rules });
  expect(save(read().shipped, '되돌림')).toEqual({ ok: true, version: 2 });
  expect(read()).toMatchObject({ version: 2, shipped: null, rules });
});
