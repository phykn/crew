import crypto from 'node:crypto';
import { expect, test, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  limited,
  broken,
  fails,
  type fakeCrew,
  handback,
  never,
  openChat,
  recordedAgents,
  reopenChat,
  reply,
  startChange,
  type Turn,
  words,
} from '../support';
import { DiskFiles } from '../../src/backend/adapters/files/files';
import { say } from '../../src/frontend/locale';
import type { Task } from '../../src/backend/domain/records';
import { usage } from '../../src/backend/domain/usage';

const snapshot = (dir: string) => new DiskFiles().snapshot(dir);

// 리드 opens the task the way the model would: by calling its start_task tool mid-turn
const opening = (fake: () => ReturnType<typeof fakeCrew>, input: Record<string, unknown>): Turn => {
  return (prompt, options) => {
    void fake().tools.get('start_task')!({ request: prompt, original: prompt, ...input });
    return reply('업무를 시작했습니다.', 'claude-secretary')(prompt, options);
  };
};

test('계획 → 코드 검토 (sent back once) → 계획 → 코드 검토 → 코드 작성 → 코드 검토·시험, each role in its own Claude session', async () => {
  const opens = opening(() => fake, { title: '검색 개선', kind: 'code' });
  const { store, fake, chat, s, project } = openChat(
    {
      리드: [opens, reply('검색을 고쳤고 코드 검토와 시험을 통과했습니다.', 'claude-secretary')],
      계획: [handback('claude-plan', { summary: '계획 v1' }), handback('claude-plan', { summary: '계획 v2' })],
      '코드 검토': [
        handback('claude-review', { summary: '범위 누락', verdict: 'rework', points: ['빈 검색어 경우가 없습니다'] }),
        handback('claude-review', { summary: '계획 통과', verdict: 'pass' }),
        handback('claude-review', { summary: '코드 통과', verdict: 'pass' }),
      ],
      '코드 작성': [
        (prompt, options) => {
          fs.writeFileSync(path.join(project, 'search.js'), 'export const search = (q) => (q ? [] : all)');
          return handback('claude-code', { summary: '검색 수정', files: ['search.js'] })(prompt, options);
        },
      ],
      시험: [handback('claude-test', { summary: '시험 통과', verdict: 'pass', checks: ['npm test: 3 passed'] })],
    },
    { files: { 'search.js': 'export const search = () => []' } },
  );

  await chat.send(s.id, '빈 검색어는 전체 목록을 보여주게 바꿔줘');
  await vi.waitFor(() => expect(store.listMessages(s.id).at(-1)!.text).toContain('통과했습니다'), { timeout: 15_000 });

  const [task] = store.listTasks(s.id);
  expect([task.status, task.kind]).toEqual(['done', 'code']);
  expect(store.listStepRuns(task.id).map((r) => [r.stepId, r.verdict])).toEqual([
    ['plan', null],
    ['plan_review', 'rework'],
    ['plan', null],
    ['plan_review', 'pass'],
    ['develop', null],
    ['review', 'pass'],
    ['test', 'pass'],
  ]);
  // The code review gets the coder's files, never the coder's own account of them, and not the plan its session already read
  const review = fake.calls.filter((c) => c.role === '코드 검토')[2].prompt;
  expect([review.includes('계획 v2'), review.includes('search.js'), review.includes('검색 수정')]).toEqual([
    false,
    true,
    false,
  ]);
  expect(review).not.toContain("The user's request");
  // The fix round gets the reviewer's point, and the second plan run resumes the first one's session
  const plans = fake.calls.filter((c) => c.role === '계획');
  expect(plans[1].prompt).toContain('빈 검색어 경우가 없습니다');
  expect(plans.map((c) => c.options.resume)).toEqual([undefined, 'claude-plan']);
  expect(recordedAgents(store, s.id).map((a) => [a.key, a.sessionRef])).toEqual([
    ['interpreter', 'claude-secretary'],
    ['conductor', 'claude-plan'],
    ['reviewer', 'claude-review'],
    ['coder', 'claude-code'],
    ['tester', 'claude-test'],
    // The librarian folds the finished task into the wiki on its own
    ['librarian', null],
  ]);
  expect(
    store
      .listEvents(s.id)
      .filter((e) => e.kind === 'status')
      .map((e) => e.detail),
  ).toEqual(['running', 'running', 'reviewing', 'fixing', 'reviewing', 'running', 'reviewing', 'done']);
  // The report 리드 is asked to give carries the changed files and the checks
  const report = fake.calls.filter((c) => c.role === '리드')[1].prompt;
  expect(report).toContain('[Task #1 finished]');
  expect(report).toContain('search.js');
  expect(report).toContain('npm test: 3 passed');
  // One log line per finished step: its start shows in the task's own status line
  const steps = store.listEvents(s.id).filter((e) => e.kind === 'step');
  expect([steps.length, steps.filter((e) => words(e).endsWith(' 시작')).length]).toEqual([7, 0]);
});

const step = (id: string, member: string, more: object = {}) => ({ id, member, label: id, does: 'x', ...more });
const pass = (id: string): Turn => handback(id, { summary: '통과', verdict: 'pass', checks: ['ok'] });
// A member that writes these files, as its step's work
const writes =
  (dir: () => string, ...files: string[]): Turn =>
  (prompt, options) => {
    for (const f of files) fs.writeFileSync(path.join(dir(), f), `${f} ${prompt.length}`);
    return handback('claude-code', { summary: '고침' })(prompt, options);
  };
const ran = (store: ReturnType<typeof openChat>['store'], id: number) => store.listStepRuns(id).map((r) => r.stepId);

test('one step is enough for a small change, and the app adds the test nobody asked for before the task may finish', async () => {
  const { store, fake, chat, s, project } = openChat({
    '코드 작성': [writes(() => project, 'a.js')],
    시험: [pass('t')],
    리드: [reply('보고')],
  });
  const task = chat.tasks.lead(s.id, '오타', 'r', [step('fix', 'coder')]) as Task;
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(ran(store, task.id)).toEqual(['fix', 'test']);
  // Four runs in all with 리드's first answer: 코드 작성, 시험, and the report
  await vi.waitFor(() =>
    expect(fake.calls.filter((c) => c.role !== '기록').map((c) => c.role)).toEqual(['코드 작성', '시험', '리드']),
  );
});

test('a change to more files than a small one is reviewed as well, and a check that fails sends it back to its maker', async () => {
  const { store, chat, s, project } = openChat({
    '코드 작성': [writes(() => project, 'a.js', 'b.js', 'c.js'), writes(() => project, 'a.js')],
    시험: [pass('t'), pass('t')],
    '코드 검토': [handback('v', { summary: '틀림', verdict: 'rework', points: ['a.js:1'] }), pass('v')],
    리드: [reply('보고')],
  });
  // 리드 calling it a typo changes nothing: the files say how large it is
  const task = chat.tasks.lead(s.id, '오타 하나', 'r', [step('fix', 'coder')]) as Task;
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(ran(store, task.id).filter((id) => id === 'fix')).toHaveLength(2);
  expect(store.readTask(task.id).workflow.steps.map((x) => [x.id, x.rework])).toEqual([
    ['fix', undefined],
    ['review', 'fix'],
    ['test', 'fix'],
  ]);
});

test('a document is proofread, a task that changes nothing needs no check, and a check before a later change does not cover it', async () => {
  const { store, chat, s, project } = openChat({
    '문서 작성': [writes(() => project, 'a.md')],
    '문서 검토': [pass('p')],
    조사: [handback('r', { summary: '조사' })],
    '코드 작성': [writes(() => project, 'a.js'), writes(() => project, 'b.js')],
    시험: [pass('t'), pass('t')],
    리드: [reply('보고'), reply('보고'), reply('보고')],
  });
  const run = async (steps: ReturnType<typeof step>[]) => {
    const task = chat.tasks.lead(s.id, 't', 'r', steps) as Task;
    await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
    return ran(store, task.id);
  };
  expect(await run([step('write', 'writer')])).toEqual(['write', 'review']);
  expect(await run([step('look', 'researcher')])).toEqual(['look']);
  expect(
    await run([
      step('one', 'coder'),
      step('test', 'tester', { checks: 'one' }),
      step('two', 'coder', { after: ['test'] }),
    ]),
  ).toEqual(['one', 'test', 'two', 'test_again']);
});

test('steps that cannot run are told back to 리드 instead of starting', () => {
  const { store, chat, s } = openChat();
  const lead = (...steps: ReturnType<typeof step>[]) => chat.tasks.lead(s.id, 't', 'r', steps);
  expect(lead(step('a', 'nobody'))).toContain('nobody cannot take a step');
  expect(lead(step('a', 'interpreter'))).toContain('interpreter cannot take a step');
  expect(lead(step('a', 'coder', { after: ['b'] }))).toContain('no step b');
  expect(lead(step('a', 'coder'), step('b', 'writer'))).toContain('both change project files at once');
  expect(store.listTasks(s.id)).toEqual([]);
});

test('리드 adds a step to a task at work, and may send a task back only twice before the user speaks', async () => {
  let release = () => {};
  const held: Turn = (p, o) =>
    new Promise((r) => (release = () => r(handback('r', { summary: '조사 1' })(p, o) as never)));
  const more = handback('r', { summary: '더 조사' });
  const { store, fake, chat, s } = openChat({
    조사: [held, more, more, more],
    리드: [reply('보고'), reply('보고'), reply('보고')],
  });
  const task = chat.tasks.lead(s.id, 't', 'r', [step('look', 'researcher')]) as Task;
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
  const now = () => store.readTask(task.id);
  const add = { steps: [step('deeper', 'researcher', { after: ['look'] })] };
  expect(chat.tasks.leadReopens(now(), '가격도', add)).toBeNull();
  release();
  await vi.waitFor(() => expect(now().status).toBe('done'));
  expect(store.listStepRuns(task.id).map((r) => r.stepId)).toEqual(['look', '_user', 'deeper']);
  expect(fake.calls.filter((c) => c.role === '조사')[1].prompt).toContain('가격도');

  expect(chat.tasks.leadReopens(now(), 'x', { step: 'nope' })).toContain('no step nope');
  expect(chat.tasks.leadReopens(now(), '출처', { step: 'deeper' })).toBeNull();
  await vi.waitFor(() => expect(now().status).toBe('done'));
  expect(ran(store, task.id).filter((id) => id === 'look')).toHaveLength(1);
  expect(chat.tasks.leadReopens(now(), '또', {})).toContain('sent back twice');
  await chat.send(s.id, '다시 해줘');
  expect(chat.tasks.leadReopens(now(), '또', {})).toBeNull();
});

test('a task an older version left before its way was decided goes on with the whole code workflow', async () => {
  const { store, chat, s } = openChat({ 계획: [never] });
  const old = {
    kind: 'assign',
    label: '',
    use: '',
    steps: [{ ...step('assign', ''), role: 'conductor', after: [], verdict: false, loops: 3, requires: [] }],
  };
  const task = store.createTask({ sessionId: s.id, kind: 'assign', title: 't', request: 'r', workflow: old });
  store.writeTaskStatus(task.id, 'stopped', '', { code: 'task.restarted' });
  expect(chat.tasks.resume(task.id)).toBe(true);
  await vi.waitFor(() => expect(ran(store, task.id)).toEqual(['plan']));
  expect(store.readTask(task.id).kind).toBe('code');
});

test("계획's question to the user waits on a card under 리드's message, and a stop closes it", async () => {
  let asked: Promise<unknown> = Promise.resolve();
  const asks: Turn = (prompt, options) => {
    asked = fake.tools.get('ask_user')!({ question: '어느 쪽인가요?', options: ['A', 'B'] });
    return asked.then((r) => handback('claude-plan', { summary: JSON.stringify(r) })(prompt, options));
  };
  const { store, fake, chat, s } = openChat({ 계획: [asks], 조사: [never], 리드: [reply('멈춤')] });
  const task = chat.tasks.start(s.id, 'code', '조사', 'r');
  await vi.waitFor(() => expect(store.openQuestionIds(s.id, task.id)).toHaveLength(1));
  const [id] = store.openQuestionIds(s.id, task.id);
  expect(store.readQuestion(id).say).toMatchObject({ code: 'card.decision', question: '어느 쪽인가요?' });
  chat.tasks.stop(task.id);
  expect(await asked).toMatchObject({ content: [{ text: 'The user did not answer; the task was stopped.' }] });
  expect(store.readQuestion(id).answer).toBe('cancel');
});

test("계획's question takes an answer in the user's own words, and hands it on as such", async () => {
  let asked: Promise<unknown> = Promise.resolve();
  const asks: Turn = () => {
    asked = fake.tools.get('ask_user')!({ question: '어느 쪽인가요?', options: ['화면', '서버'] });
    return new Promise(() => {});
  };
  const { store, fake, chat, s } = openChat({ 계획: [asks] });
  const task = chat.tasks.start(s.id, 'code', '조사', 'r');
  await vi.waitFor(() => expect(store.openQuestionIds(s.id, task.id)).toHaveLength(1));
  const [id] = store.openQuestionIds(s.id, task.id);
  expect(store.readQuestion(id).payload).toMatchObject({ free: true });
  expect(() => chat.questions.answer(id, '  ')).toThrow('not one of the options');
  chat.questions.answer(id, ' 둘 다 아니고 게이트웨이 ');
  expect(await asked).toMatchObject({
    content: [{ text: 'The user answered in their own words: 둘 다 아니고 게이트웨이' }],
  });
});

test.each([
  ['login', { error: 'authentication_failed', status: 401 }, 'chat.noLogin'],
  ['billing', { error: 'billing_error', status: 400 }, 'chat.billing'],
])(
  'a task that meets a %s problem stops at once with that as its reason, and goes on once it is put right',
  async (_n, o, code) => {
    const { store, fake, chat, s } = openChat({
      조사: [fails('no', o), handback('r', { summary: '조사' })],
      리드: [reply('멈춤 보고'), reply('끝 보고')],
    });
    const task = chat.tasks.start(s.id, 'research', '조사', 'r');
    await vi.waitFor(() =>
      expect(store.listMessages(s.id).at(-1)).toMatchObject({ text: '멈춤 보고', taskId: task.id }),
    );
    expect(fake.calls.filter((c) => c.role === '조사')).toHaveLength(1);
    expect(store.readTask(task.id).status).toBe('stopped');
    expect(chat.tasks.progress(s.id)[0].why).toMatchObject({ code: 'task.blocked', why: { code } });
    expect(chat.tasks.resume(task.id)).toBe(true);
    await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  },
);

test('a limit met by one of two steps side by side stops the other too, so the task pauses at once', async () => {
  const { store, chat, s } = openChat({
    '코드 작성': [handback('c', { summary: 'x' })],
    '코드 검토': [limited()],
    시험: [never],
    리드: [reply('보고')],
  });
  const task = startChange(chat, s.id, 't', 'r');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('stopped'));
  expect(store.lastSay(task.id)!.code).toBe('task.limit');
  expect(store.listStepRuns(task.id).some((r) => r.status === 'running')).toBe(false);
});

test('a task stopped and resumed while a limit is settling goes on instead of failing on the pause it left', async () => {
  const pass = handback('v', { summary: '통과', verdict: 'pass', checks: ['ok'] });
  const { store, chat, s } = openChat({
    '코드 작성': [handback('c', { summary: 'x' })],
    '코드 검토': [limited(), pass],
    시험: [never, pass],
    리드: [reply('보고')],
  });
  const finish = store.finishStepRun.bind(store);
  let cuts = 0;
  vi.spyOn(store, 'finishStepRun').mockImplementation((id, status, ...rest) => {
    finish(id, status, ...rest);
    if (status !== 'stopped' || ++cuts !== 2) return;
    chat.tasks.stop(task.id);
    chat.tasks.resume(task.id);
  });
  const task = startChange(chat, s.id, 't', 'r');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
});

test('an overloaded service is tried again after the waits, and the failure names it and carries its task', async () => {
  const busy = fails('API Error: 529 Overloaded', { error: 'rate_limit', status: 529 });
  const { store, fake, chat, s } = openChat({ 조사: [busy, busy, busy, busy], 리드: [reply('실패 보고')] });
  chat.tasks.retryWaits = [0, 0, 0];
  const task = chat.tasks.start(s.id, 'research', '조사', 'r');
  await vi.waitFor(() => expect(store.listMessages(s.id).at(-1)).toMatchObject({ text: '실패 보고', taskId: task.id }));
  expect(store.readTask(task.id).status).toBe('failed');
  expect(fake.calls.filter((c) => c.role === '조사')).toHaveLength(4);
  expect(say(store.lastSay(task.id)!)).toBe(
    '조사 업무 실패: 조사가 3번 다시 시도해도 실패했습니다. 마지막 오류: 모델 서비스가 붐비거나 문제가 있었습니다',
  );
  expect(fake.calls.at(-1)!.prompt).toContain('the last error: the model service was overloaded or in trouble');
});

test('a restart that cut tasks says so once in the chat of each session, and once for an answer or a report it cut', async () => {
  const { store, chat, db, paths, p, s } = openChat({ 조사: [never, never], 리드: [never] });
  chat.tasks.start(s.id, 'research', '하나', 'r');
  chat.tasks.start(s.id, 'research', '둘', 'r');
  const other = chat.createSession(p.id);
  void chat.send(other.id, '설명해줘');
  const third = chat.createSession(p.id);
  const told = store.createTask({
    sessionId: third.id,
    kind: 'research',
    title: '셋',
    request: 'r',
    workflow: chat.workflows.shipped[0],
  });
  for (const status of ['running', 'done'] as const) store.writeTaskStatus(told.id, status, '', { code: 'task.done' });
  await vi.waitFor(() => expect(chat.runs.live(other.id)).toBeDefined());
  const { store: after, chat: again, fake } = reopenChat({ db, paths }, { 리드: [reply('셋 보고')] });
  const last = (id: number) => after.listMessages(id).map((m) => m.say && [m.say.code, m.taskId, say(m.say)]);
  expect(last(s.id)).toEqual([
    [
      'chat.restarted',
      null,
      '앱이 닫혀 하나, 둘 업무가 멈췄습니다. 업무 카드의 재개 버튼으로 멈춘 곳부터 이어서 할 수 있습니다.',
    ],
  ]);
  expect(last(other.id).at(-1)).toEqual(['chat.restarted', null, '앱이 닫혀 답변이 끊겼습니다. 다시 시도해 주세요.']);
  expect(last(third.id)).toEqual([['chat.untold', told.id, '셋 업무는 끝났지만, 앱이 닫혀 결과를 전하지 못했습니다.']]);
  // Sent again, the report is given as it would have been
  await again.retry(third.id);
  expect(fake.calls[0].prompt).toContain(`[Task #${told.id} finished]`);
  expect(after.listMessages(third.id).at(-1)).toMatchObject({ text: '셋 보고', taskId: told.id });
  // The next start finds nothing more to say
  expect(reopenChat({ db, paths }).store.listMessages(s.id)).toHaveLength(1);
});

test('a task past its loop limit goes back to 계획 once to re-plan, and stops for the user when it fails again', async () => {
  const opens = opening(() => fake, { title: '검색 개선', kind: 'code' });
  const again = handback('claude-review', { summary: '범위 누락', verdict: 'rework', points: ['빈 검색어'] });
  const plan = (v: number) => handback('claude-plan', { summary: `계획 v${v}` });
  const { store, fake, chat, p, s } = openChat({
    리드: [opens, reply('멈췄습니다.', 'claude-secretary')],
    계획: [plan(1), plan(2), plan(3), plan(4)],
    '코드 검토': [again, again, again, again],
  });
  const base = chat.workflows.current(p.id, 'code');
  const steps = base.rules.steps.map((st) => (st.id === 'plan_review' ? { ...st, loops: 1 } : st));
  chat.workflows.save({
    projectId: p.id,
    kind: 'code',
    base: base.version,
    rules: { ...base.rules, steps },
    by: { name: 't' },
    scope: 'future',
  });

  await chat.send(s.id, '검색 고쳐줘');
  await vi.waitFor(() => expect(store.listTasks(s.id)[0].status).toBe('failed'), { timeout: 15_000 });
  const plans = fake.calls.filter((c) => c.role === '계획');
  expect([plans.length, plans[2].prompt]).toEqual([4, expect.stringContaining('Re-plan: 계획 was fixed 1 times')]);
  expect(fake.calls.filter((c) => c.role === '리드')[1].prompt).toContain('계획 was fixed 1 times');
});

test('a redo that changes no file and is sent back again stops the task for the user instead of looping', async () => {
  const no = handback('claude-review', { summary: '범위 밖', verdict: 'rework', points: ['범위 밖'] });
  const { store, fake, chat, s, project } = openChat(
    {
      리드: [reply('멈췄습니다.', 'claude-secretary')],
      '코드 작성': [writes(() => project, 'a.js'), handback('claude-code', { summary: '그대로 둠' })],
      '코드 검토': [no, no],
      시험: [pass('t'), pass('t')],
    },
    { files: { 'a.js': 'a' } },
  );
  const task = startChange(chat, s.id, '수정', '고쳐줘');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('failed'), { timeout: 15_000 });
  expect(ran(store, task.id).filter((id) => id === 'develop')).toHaveLength(2);
  await vi.waitFor(() =>
    expect(fake.calls.filter((c) => c.role === '리드')[0].prompt).toContain('was redone without changing anything'),
  );
});

test('a broken step fails after its retries; a stopped task leaves the other running; a restart is resumed', async () => {
  let release = () => {};
  // Answers only when released, like a long real step
  const held: Turn = (p, o) => new Promise((r) => (release = () => r(reply('', 'claude-research')(p, o) as never)));
  const broken = reply('형식 없음', 'claude-research');
  const { store, fake, chat, s, db, paths } = openChat(
    {
      리드: [reply('실패 보고', 'claude-secretary')],
      조사: [broken, broken, broken, broken, held],
      계획: [never],
    },
    { files: { 'a.js': 'a' } },
  );

  const one = chat.tasks.start(s.id, 'research', '조사 1', 'r');
  await vi.waitFor(() => expect(store.readTask(one.id).status).toBe('failed'));
  expect(store.listStepRuns(one.id).map((r) => r.status)).toEqual(['failed', 'failed', 'failed', 'failed']);
  await vi.waitFor(() => expect(fake.calls.at(-1)!.prompt).toContain(`[Task #${one.id} stopped]`));

  const two = chat.tasks.start(s.id, 'research', '조사 2', 'r');
  const three = chat.tasks.start(s.id, 'code', '코드', 'r');
  await vi.waitFor(() => expect(fake.calls.filter((c) => c.role === '조사' || c.role === '계획')).toHaveLength(6));
  expect(chat.tasks.stop(two.id)).toBe(true);
  expect(store.readTask(two.id).status).toBe('stopping');
  release();
  await vi.waitFor(() => expect(store.readTask(two.id).status).toBe('stopped'));
  expect(store.readTask(three.id).status).toBe('running');

  // A restart cuts off what was running; the user's word resumes it from the unfinished step
  const {
    store: after,
    fake: fresh,
    chat: again,
  } = reopenChat({ db, paths }, { 계획: [handback('p', { summary: '계획' }), never], '코드 검토': [never] });
  const recovered = after.listEvents(s.id).filter((e) => e.say?.code === 'task.restarted');
  expect([recovered.map((e) => e.taskId), after.readTask(three.id).status]).toEqual([[three.id], 'stopped']);
  expect(again.tasks.resume(three.id)).toBe(true);
  await vi.waitFor(() => expect(fresh.calls.map((c) => c.role)).toEqual(['계획', '코드 검토']));
});

test('a step queued before a stop is not run again by the resume', async () => {
  let release = () => {};
  const held: Turn = (p, o) => new Promise((r) => (release = () => r(reply('', 'claude-plan')(p, o) as never)));
  const { store, fake, chat, p, s } = openChat({
    계획: [held, handback('claude-plan', { summary: '계획' })],
    '코드 검토': [never],
  });
  // 계획's lane is busy, so the task's plan step waits behind it
  void chat.runs.run(store.readMember(p.id, 'conductor'), s.id, null, 'hold');
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
  const task = chat.tasks.start(s.id, 'code', 't', 'r');
  expect(store.listStepRuns(task.id).map((r) => r.stepId)).toEqual(['plan']);

  chat.tasks.stop(task.id);
  chat.tasks.resume(task.id);
  release();
  await vi.waitFor(() => expect(fake.calls.map((c) => c.role)).toContain('코드 검토'));
  expect(fake.calls.filter((c) => c.role === '계획')).toHaveLength(2);
});

test('a usage limit pauses the task and 리드 reports what is done and left; usage adds up per role and model', async () => {
  const lifts = Math.floor(Date.now() / 1000) + 3600;
  const { store, fake, chat, s } = openChat({
    계획: [handback('p', { summary: '계획 완료' })],
    '코드 검토': [limited(lifts)],
    리드: [reply('한도 보고')],
  });
  const task = chat.tasks.start(s.id, 'code', '검색', 'r');
  await vi.waitFor(() => expect(fake.calls.at(-1)!.role).toBe('리드'));
  expect(store.readTask(task.id).status).toBe('stopped');
  // No retry was spent on it, and the card says until when
  expect(fake.calls.filter((c) => c.role === '코드 검토')).toHaveLength(1);
  expect(chat.tasks.progress(s.id)[0].why).toEqual({ code: 'task.limit', title: '검색', until: lifts * 1000 });
  await vi.waitFor(() => expect(store.listMessages(s.id).at(-1)).toMatchObject({ text: '한도 보고', taskId: task.id }));
  const report = fake.calls.at(-1)!.prompt;
  expect(report).toContain(`[Task #${task.id} paused]`);
  expect(report).toContain('계획 완료');
  expect(report).toMatch(/Left to do\n- 계획 검토\n- 코드 작성/);
  // reply() charges 10 in, 5 out, $0.01 per run
  expect(usage(store.listRunSpend(s.id)).map((u) => [u.model, u.runs, u.inputTokens, u.outputTokens])).toEqual(
    expect.arrayContaining([
      ['opus', 1, 10, 5],
      ['opus', 1, 10, 5],
    ]),
  );
});

test('each change is a version the verdicts judge, and a follow-up reopens the same task at the plan of 계획', async () => {
  // 코드 작성 really edits the project, so the version comes from the files, not from what the handback claims
  const edit =
    (text: string): Turn =>
    (prompt, options) => {
      fs.writeFileSync(path.join(project, 'search.js'), text);
      return handback('claude-code', { summary: text, files: ['wrong.js'] })(prompt, options);
    };
  const pass = (sid: string): Turn => handback(sid, { summary: '통과', verdict: 'pass', checks: ['ok'] });
  const { store, fake, chat, s, project } = openChat(
    {
      리드: [reply('보고 1', 'claude-secretary'), reply('보고 2', 'claude-secretary')],
      계획: [handback('claude-plan', { summary: '계획' }), handback('claude-plan', { summary: '계획 2' })],
      '코드 검토': [pass('claude-review'), pass('claude-review'), pass('claude-review'), pass('claude-review')],
      '코드 작성': [edit('v1'), edit('v2')],
      시험: [pass('claude-test'), pass('claude-test')],
    },
    { files: { 'search.js': 'v0', 'old.txt': 'before the task' } },
  );

  const task = chat.tasks.start(s.id, 'code', '검색', '검색 고쳐줘');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(store.latestVersion(task.id)!.files).toEqual(['search.js']);

  expect(chat.tasks.reopen(task.id, '대소문자 무시')).toBe(true);
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  const v2 = store.latestVersion(task.id)!;
  const verdicts = store.listStepRuns(task.id).filter((r) => ['review', 'test'].includes(r.stepId));
  expect(verdicts.slice(-2).map((r) => r.versionId)).toEqual([v2.id, v2.id]);
  expect(store.readTask(task.id).request).toContain('More from the user: 대소문자 무시');
  expect(fake.calls.filter((c) => c.role === '계획')[1].prompt).toContain('대소문자 무시');
  expect(store.listTasks(s.id)).toHaveLength(1);
});

test('words added while 코드 작성 is at work send 코드 작성 back with them, and the checks judge the redo', async () => {
  let release = () => {};
  const edit =
    (text: string): Turn =>
    (prompt, options) => {
      fs.writeFileSync(path.join(project, 'calc.js'), text);
      return handback('claude-code', { summary: text })(prompt, options);
    };
  // The first turn waits, so the words arrive while 코드 작성 is still working
  const held: Turn = (p, o) => new Promise((r) => (release = () => r(edit('v1')(p, o) as never)));
  const pass = (sid: string): Turn => handback(sid, { summary: '통과', verdict: 'pass', checks: ['ok'] });
  const { store, fake, chat, s, project } = openChat(
    {
      리드: [reply('보고', 'claude-secretary')],
      '코드 작성': [held, edit('v2')],
      '코드 검토': [pass('r'), pass('r')],
      시험: [pass('t'), pass('t')],
    },
    { files: { 'calc.js': 'v0' } },
  );
  const task = startChange(chat, s.id, 'sqrt', 'sqrt 추가');
  await vi.waitFor(() => expect(fake.calls.map((c) => c.role)).toContain('코드 작성'));

  expect(chat.tasks.reopen(task.id, '에러 메시지는 영어로')).toBe(true);
  release();
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  const coder = fake.calls.filter((c) => c.role === '코드 작성');
  expect(coder).toHaveLength(2);
  expect(coder[1].prompt).toContain('에러 메시지는 영어로');
  expect(store.readTask(task.id).request).toContain('More from the user: 에러 메시지는 영어로');
  // Each check's last verdict is on the redo's version
  const v = store.latestVersion(task.id)!.id;
  const checks = store.listStepRuns(task.id).filter((r) => ['review', 'test'].includes(r.stepId));
  expect(checks.slice(-2).map((r) => r.versionId)).toEqual([v, v]);
});

test('a step cut off right after saving resumes from that step and checks the saved file', async () => {
  const { store, chat, p, s, db, project, paths } = openChat({}, { files: { 'search.js': 'v0' } });
  const task = store.createTask({
    sessionId: s.id,
    kind: 'code',
    title: '검색',
    request: 'r',
    workflow: chat.workflows.shipped.find((w) => w.kind === 'code')!,
  });
  store.writeBaseline(task.id, await snapshot(project));
  const member = (key: string) => store.readMember(p.id, key).id;
  store.finishStepRun(store.startStepRun(task.id, 'plan', member('conductor')), 'done', {
    summary: '계획',
    body: '',
    points: [],
    files: [],
    checks: [],
    notes: [],
  });
  store.finishStepRun(store.startStepRun(task.id, 'plan_review', member('reviewer')), 'done', {
    summary: '통과',
    body: '',
    verdict: 'pass',
    points: [],
    files: [],
    checks: [],
    notes: [],
  });
  store.startStepRun(task.id, 'develop', member('coder'));
  store.writeTaskStatus(task.id, 'running', '코드 작성', { code: 'task.stage', stage: '코드 작성' });
  fs.writeFileSync(path.join(project, 'search.js'), 'v1');

  const { fake: fresh, chat: again } = reopenChat({ db, paths }, { '코드 작성': [never] });
  expect(again.tasks.resume(task.id)).toBe(true);
  await vi.waitFor(() => expect(fresh.calls.map((c) => c.role)).toEqual(['코드 작성']));
  expect(fresh.calls[0].prompt).toContain('cut off after changing: search.js');
});

test('reopening a task without a plan takes the change to whoever made its result', () => {
  const { store, chat, s } = openChat({ '코드 검토': [never] });
  const task = store.createTask({
    sessionId: s.id,
    kind: 'improve',
    title: '개선',
    request: 'r',
    workflow: chat.workflows.shipped.find((w) => w.kind === 'improve')!,
  });
  store.writeTaskStatus(task.id, 'done', '', { code: 'task.done', title: '개선' });
  expect(chat.tasks.reopen(task.id, '다시 봐줘')).toBe(true);
  expect(
    store
      .listStepRuns(task.id)
      .filter((r) => r.stepId === '_user')
      .map((r) => r.handback?.target),
  ).toEqual(['structure']);
});

test('a step whose SDK cannot load fails after its retries and 리드 hears of it, instead of the task hanging', async () => {
  const { store, chat, s } = openChat({}, { sdk: broken });
  chat.tasks.retryWaits = [0, 0, 0];
  const task = chat.tasks.start(s.id, 'research', '조사', 'r');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('failed'));
  expect(store.listStepRuns(task.id).map((r) => r.error)).toEqual(Array(4).fill('SDK를 불러오지 못함'));
});

test('a run that meets a passing fault is tried again after a wait', async () => {
  const at: number[] = [];
  const failed =
    (subtype: string, errors: string[]): Turn =>
    (_p, o) => {
      at.push(Date.now());
      return [
        { type: 'system', subtype: 'init', session_id: 'r', model: o.model },
        { type: 'result', subtype, errors, num_turns: 1, total_cost_usd: 0, modelUsage: {} },
      ] as never;
    };
  const { store, chat, s } = openChat({
    리드: [reply('보고 1')],
    조사: [failed('error_during_execution', ['overloaded']), handback('r', { summary: '조사' })],
  });
  chat.tasks.retryWaits = [50, 50, 50];
  const first = chat.tasks.start(s.id, 'research', '조사 1', 'r');
  await vi.waitFor(() => expect(store.readTask(first.id).status).toBe('done'));
  expect(Date.now() - at[0]).toBeGreaterThanOrEqual(45);
});

test("a step's files are the ones it wrote, not a file someone else changed meanwhile", async () => {
  const edit: Turn = async (prompt, options) => {
    const file = path.join(project, 'search.js');
    // The write goes through the guard, as the model's Write call would
    await options.canUseTool!('Write', { file_path: file, content: 'v1' }, {
      signal: new AbortController().signal,
    } as never);
    fs.writeFileSync(file, 'v1');
    fs.writeFileSync(path.join(project, 'notes.md'), 'the user, in another window');
    return handback('c', { summary: '수정' })(prompt, options);
  };
  const pass = handback('x', { summary: '통과', verdict: 'pass', checks: ['ok'] });
  const { store, chat, s, project } = openChat(
    { 리드: [reply('보고')], '코드 작성': [edit], '코드 검토': [pass], 시험: [pass] },
    { files: { 'search.js': 'v0', 'notes.md': 'n0' } },
  );
  const task = startChange(chat, s.id, '검색', '검색 고쳐줘');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(store.latestVersion(task.id)!.files).toEqual(['search.js']);
  expect(store.listStepRuns(task.id).find((r) => r.stepId === 'develop')!.handback!.files).toEqual(['search.js']);
});

test('a file a member who writes the project only claims is not among its files, and makes no version', async () => {
  const pass = handback('x', { summary: '통과', verdict: 'pass', checks: ['ok'] });
  const { store, chat, s } = openChat(
    {
      리드: [reply('보고')],
      '코드 작성': [handback('c', { summary: '수정', files: ['search.js'] })],
      '코드 검토': [pass],
      시험: [pass],
    },
    { files: { 'search.js': 'v0' } },
  );
  const task = startChange(chat, s.id, '검색', '검색 고쳐줘');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(store.listStepRuns(task.id).find((r) => r.stepId === 'develop')!.handback!.files).toEqual([]);
  expect(store.latestVersion(task.id)).toBeNull();
});

test('a step that ends first leaves the write reservation of the step still at work beside it', async () => {
  let finish = () => {};
  const finished = new Promise<void>((r) => (finish = r));
  const write: Turn = async (prompt, options) => {
    await options.canUseTool!('Write', { file_path: path.join(project, 'a.js'), content: 'v1' }, {
      signal: new AbortController().signal,
    } as never);
    await finished;
    return handback('c', { summary: '수정' })(prompt, options);
  };
  const { store, chat, p, s, project } = openChat(
    { '코드 작성': [write], 시험: [handback('t', { summary: '시험' })], 리드: [reply('보고')] },
    { files: { 'a.js': 'v0' } },
  );
  // 시험 may write the project here, so both steps hold the task's reservations side by side
  chat.members.setPermissions(store.readMember(p.id, 'tester').id, { write: 'project' });
  const step = (id: string, role: string) => ({
    id,
    role,
    label: id,
    does: id,
    after: [],
    verdict: false,
    loops: 3,
    requires: [],
  });
  const task = store.createTask({
    sessionId: s.id,
    kind: 'code',
    title: '둘',
    request: 'r',
    workflow: { kind: 'code', label: '둘', use: 'u', steps: [step('make', 'coder'), step('check', 'tester')] },
  });
  store.writeBaseline(task.id, await snapshot(project));
  void chat.tasks.drive(task.id);
  const locks = chat.runs.locksOf(p);
  await vi.waitFor(() => expect(store.listStepRuns(task.id).find((r) => r.stepId === 'check')?.status).toBe('done'));
  expect([...(locks.held.get(task.id) ?? [])].some((f) => f.endsWith('a.js'))).toBe(true);
  finish();
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(locks.held.has(task.id)).toBe(false);
});

test('two steps for one role at once run side by side through a copy, which leaves when the task ends', async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const waits: Turn = (prompt, options) =>
    gate.then(() => handback('r', { summary: '조사' })(prompt, options) as never);
  const { store, fake, chat, p, s } = openChat({ 조사: [waits, waits], 리드: [reply('보고')] });
  const base = chat.workflows.current(p.id, 'research');
  const step = (id: string) => ({ id, role: 'researcher', label: `조사 ${id}`, does: '조사한다.' });
  chat.workflows.save({
    projectId: p.id,
    kind: 'research',
    base: base.version,
    rules: { ...base.rules, steps: [step('a'), step('b')] },
    by: { name: 't' },
    scope: 'future',
  });

  const task = chat.tasks.start(s.id, 'research', '조사', 'r');
  await vi.waitFor(() => expect(fake.calls.filter((c) => c.role === '조사')).toHaveLength(2));
  const copy = store.listMembers(p.id).find((m) => m.temp)!;
  expect([store.assignee(task.id, 'b'), copy.key, copy.status]).toEqual([copy.id, 'researcher-1-b', 'hired']);
  release();
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(store.readMemberById(copy.id).status).toBe('unhired');
});

test('a step that keeps handing back without what the next step needs fails with that reason on record', async () => {
  const bare = handback('claude-test', { summary: '시험', verdict: 'pass' });
  const { store, chat, s } = openChat({
    리드: [reply('실패 보고', 'claude-secretary')],
    시험: [bare, bare, bare, bare],
  });
  const workflow = {
    kind: 'check',
    label: '',
    use: '',
    steps: [
      {
        id: 'test',
        role: 'tester',
        label: '시험',
        does: 'x',
        after: [],
        verdict: false,
        loops: 3,
        requires: ['checks' as const],
      },
    ],
  };
  const task = chat.tasks.create(s.id, 'check', '시험', 'r', workflow);
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('failed'));
  const failed = store.listEvents(s.id).find((e) => e.say?.code === 'step.failed')!;
  expect(JSON.parse(failed.detail!).errors).toEqual(Array(4).fill('missing checks'));
});

test('a stop pressed while a usage limit is settling stops the task instead of leaving it stopping', async () => {
  const { store, chat, s } = openChat({
    '코드 작성': [handback('c', { summary: 'x' })],
    '코드 검토': [limited()],
    시험: [never],
    리드: [reply('보고')],
  });
  const finish = store.finishStepRun.bind(store);
  vi.spyOn(store, 'finishStepRun').mockImplementation((id, status, ...rest) => {
    finish(id, status, ...rest);
    if (status === 'stopped') chat.tasks.stop(task.id);
  });
  const task = startChange(chat, s.id, 't', 'r');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('stopped'));
  expect(store.lastSay(task.id)!.code).toBe('task.stopped');
  expect(chat.tasks.resume(task.id)).toBe(true);
  chat.tasks.stop(task.id);
});

test('an error nobody expected ends the task with its words, instead of leaving it at work', async () => {
  const { store, chat, s } = openChat({ 리드: [reply('보고')] });
  chat.tasks.steps = async () => {
    throw new Error('disk gone');
  };
  const task = chat.tasks.start(s.id, 'code', 't', 'r');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('failed'));
  expect(JSON.stringify(store.listEvents(s.id))).toContain('disk gone');
});

test("a file one task made goes to the next only once the first task's version is kept, stopped or not", async () => {
  let release = () => {};
  const signal = new AbortController().signal;
  const write =
    (text: string, end: (options: Parameters<Turn>[1]) => Promise<void>): Turn =>
    async (prompt, options) => {
      const file = path.join(project, 'a.js');
      for (let i = 0; i < 2; i++) {
        const said = await options.canUseTool!('Write', { file_path: file, content: text }, { signal } as never);
        if (said!.behavior === 'allow') break;
      }
      fs.writeFileSync(file, text);
      await end(options);
      return handback('c', { summary: text })(prompt, options);
    };
  const { store, chat, p, s, project } = openChat(
    {
      리드: [reply('보고'), reply('보고')],
      '코드 작성': [write('one', () => new Promise((r) => (release = r)))],
      시험: [write('two', async () => {})],
    },
    { files: { 'a.js': 'zero' } },
  );
  const step = (role: string) => ({ id: 'make', role, label: 'make', does: 'd', after: [], loops: 3, requires: [] });
  const make = (role: string) => {
    const workflow = { kind: 'code', label: '', use: '', steps: [{ ...step(role), verdict: false }] };
    return chat.tasks.create(s.id, 'code', role, 'r', workflow);
  };
  // Writing is outside the tester's role, so no card may hold it up here
  store.setMode(p.id, 'auto');
  chat.members.setPermissions(store.readMember(p.id, 'tester').id, { write: 'project' });
  const first = make('coder');
  await vi.waitFor(() => expect(fs.readFileSync(path.join(project, 'a.js'), 'utf8')).toBe('one'));
  // From here a snapshot takes a while, as in a big project
  const { files } = chat;
  const snapshot = files.snapshot.bind(files);
  files.snapshot = async (dir) => {
    await new Promise((r) => setTimeout(r, 60));
    return snapshot(dir);
  };
  const second = make('tester');
  const log = () => store.listEvents(s.id).map((e) => e.kind);
  await vi.waitFor(() => expect(log()).toContain('waiting'));
  chat.tasks.stop(first.id);
  release();
  await vi.waitFor(() => expect(fs.readFileSync(path.join(project, 'a.js'), 'utf8')).toBe('two'));
  const one = store.versionSnapshot(store.latestVersion(first.id)!.id)['a.js'];
  expect(one).toBe(crypto.createHash('sha1').update('one').digest('hex'));
  await vi.waitFor(() => expect(store.latestVersion(second.id)?.files).toEqual(['a.js']));
});

test('a task cut before its start was kept has it kept when it resumes, and one whose folder is gone fails saying so', async () => {
  const { store, chat, s, project } = openChat(
    { 리드: [reply('보고'), reply('보고')], 조사: [handback('r', { summary: '조사' })] },
    { files: { 'a.js': 'a' } },
  );
  const [step] = chat.workflows.shipped.find((w) => w.kind === 'research')!.steps;
  const workflow = { kind: 'research', label: '', use: '', steps: [{ ...step, role: 'researcher' }] };
  const task = store.createTask({ sessionId: s.id, kind: 'research', title: 't', request: 'r', workflow });
  store.recoverInterrupted();
  store.writeTaskStatus(task.id, 'stopped', '', { code: 'task.restarted' });
  expect(chat.tasks.resume(task.id)).toBe(true);
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(Object.keys(store.readBaseline(task.id))).toEqual(['a.js']);

  fs.rmSync(project, { recursive: true });
  const gone = chat.tasks.create(s.id, 'research', 't', 'r', workflow);
  await vi.waitFor(() => expect(store.readTask(gone.id).status).toBe('failed'));
  expect(JSON.stringify(store.lastSay(gone.id))).toContain('ENOENT');
});
