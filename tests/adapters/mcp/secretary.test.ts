import { expect, test, vi } from 'vitest';
import { secretaryTools } from '../../../src/backend/adapters/mcp/secretary';
import { never, openChat, recordedAgents, reply, toolText } from '../../support';

test('"그거 다시 해줘" with two finished tasks waits on a card, then reopens the one picked', async () => {
  const { store, fake, chat, s } = openChat({ '코드 작성': [never] });
  const code = chat.workflows.shipped.find((w) => w.kind === 'code')!;
  const [one, two] = ['검색', '정렬'].map((title) =>
    store.createTask({ sessionId: s.id, kind: 'code', title, request: 'r', workflow: code }),
  );
  for (const t of [one, two]) store.writeTaskStatus(t.id, 'done', '', { code: 'task.done', title: t.title });
  secretaryTools(fake.sdk, chat, s.id);
  const reopened = fake.tools.get('reopen_task')!({ change: '그거 다시 해줘' });
  await vi.waitFor(() =>
    expect(store.listMessages(s.id).at(-1)!.question!.options).toEqual([`#${one.id} 검색`, `#${two.id} 정렬`]),
  );
  expect([store.readTask(one.id).status, store.readTask(two.id).status]).toEqual(['done', 'done']);
  chat.questions.answer(store.listMessages(s.id).at(-1)!.question!.id, `#${two.id} 정렬`);
  await reopened;
  expect([store.readTask(one.id).status, store.readTask(two.id).status]).toEqual(['done', 'running']);
});

test('a request that reads two ways is asked on a card, and the pick comes back to 리드', async () => {
  const { store, fake, chat, s } = openChat({});
  secretaryTools(fake.sdk, chat, s.id);
  const asked = toolText(fake, 'ask_user', { question: '어느 화면인가요?', options: ['로그인', '가입'] });
  await vi.waitFor(() => expect(store.listMessages(s.id).at(-1)!.question!.options).toEqual(['로그인', '가입']));
  chat.questions.answer(store.listMessages(s.id).at(-1)!.question!.id, '가입');
  expect(await asked).toBe('The user chose: 가입');
});

test("start_task answers with the new task's number and title, or with why its steps cannot run", async () => {
  const { store, fake, chat, s } = openChat({ '코드 작성': [never] });
  secretaryTools(fake.sdk, chat, s.id);
  const start = (how: object) =>
    toolText(fake, 'start_task', { title: '검색 고치기', request: 'r', original: 'r', ...how });
  const steps = [{ id: 'fix', member: 'coder', label: '고치기', does: 'x' }];
  expect(await start({})).toContain('either steps or a kind');
  expect(await start({ steps, kind: 'code' })).toContain('either steps or a kind');
  expect(await start({ steps: [{ ...steps[0], after: ['gone'] }] })).toBe(
    'Not started: 고치기: no step gone to come after.',
  );
  expect(store.listTasks(s.id)).toEqual([]);
  expect(await start({ steps })).toBe('Started task #1 "검색 고치기".');
});

test('a question to a member at work is answered by a copy of its session, which cannot write, while the work goes on', async () => {
  const { store, fake, chat, p, s } = openChat({
    '코드 작성': [
      reply('검색을 맡았습니다', 'claude-dev'),
      never,
      reply('빈 검색어 처리를 고치는 중입니다', 'claude-copy'),
    ],
  });
  const coder = store.readMember(p.id, 'coder');
  secretaryTools(fake.sdk, chat, s.id);
  expect(await toolText(fake, 'ask_member', { role: '코드 작성', question: '지금 뭐 해?' })).toBe(
    '코드 작성 has not worked in this session yet, so there is no conversation to ask.',
  );
  await chat.runs.run(coder, s.id, null, '검색 고쳐줘');
  void chat.runs.run(coder, s.id, null, '이어서 해줘');
  await vi.waitFor(() => expect(chat.runs.busy(coder.id)).toBe(true));

  expect(await toolText(fake, 'ask_member', { role: '코드 작성', question: '지금 뭐 해?' })).toBe(
    '빈 검색어 처리를 고치는 중입니다',
  );
  const copy = fake.calls.at(-1)!;
  expect([copy.options.resume, copy.options.forkSession]).toEqual(['claude-dev', true]);
  expect(copy.prompt).toContain('지금 뭐 해?');
  const write = await copy.options.canUseTool!('Write', { file_path: 'x' }, {
    signal: new AbortController().signal,
  } as never);
  expect(write?.behavior).toBe('deny');
  // The work is still at work in its own session, and that session is still the one the member continues
  expect(chat.runs.busy(coder.id)).toBe(true);
  expect(fake.calls.filter((c) => c.prompt.includes('지금 뭐 해?'))).toHaveLength(1);
  expect(recordedAgents(store, s.id).find((a) => a.key === 'coder')!.sessionRef).toBe('claude-dev');
});

test("change_workflow for one task takes only a task of this conversation and kind, never another project's", async () => {
  const { store, fake, chat, s, project } = openChat();
  const code = chat.workflows.shipped.find((w) => w.kind === 'code')!;
  const elsewhere = store.createSession(store.addProject(`${project}-other`).id);
  const foreign = store.createTask({
    sessionId: elsewhere.id,
    kind: 'code',
    title: '남의 업무',
    request: 'r',
    workflow: code,
  });
  secretaryTools(fake.sdk, chat, s.id);
  const change = (task_id: number) =>
    toolText(fake, 'change_workflow', {
      kind: 'code',
      base_version: 0,
      rules: { ...code, label: '바뀜' },
      scope: 'once',
      task_id,
    });
  expect(await change(foreign.id)).toContain('Not saved');
  expect(await change(999)).toContain('Not saved');
  expect(store.readTask(foreign.id).workflow.label).toBe(code.label);
});

test('리드 keeps a task’s steps as a workflow, renames it, and runs it whole, and an unknown one is told back', async () => {
  const { store, fake, chat, p, s } = openChat({ '코드 작성': [never, never] });
  secretaryTools(fake.sdk, chat, s.id);
  const call = (name: string, a: Record<string, unknown>) => toolText(fake, name, a);
  const words = { title: '버그', request: 'r', original: 'r' };
  await call('start_task', { ...words, steps: [{ id: 'fix', member: 'coder', label: '고치기', does: '고친다' }] });
  const [task] = store.listTasks(s.id);
  const kept = { name: '버그 고치기', use: '버그를 고칠 때' };
  expect(await call('save_workflow', kept)).toContain('Not saved');
  expect(await call('save_workflow', { ...kept, task_id: task.id })).toBe('Saved as "버그 고치기" (own-1).');
  const { version, rules } = JSON.parse(await call('read_workflow', { kind: 'own-1' }));
  const change = { kind: 'own-1', base_version: version, rules: { ...rules, label: '급한 버그' }, scope: 'future' };
  expect(await call('change_workflow', change)).toBe('Saved as version 2.');
  expect(chat.workflows.list(p.id)[0]).toMatchObject({ kind: 'own-1', label: '급한 버그' });
  expect(await call('start_task', { ...words, kind: 'own-1' })).toContain('Started');
  expect(await call('start_task', { ...words, kind: 'nope' })).toContain('there are: own-1, code');
});
