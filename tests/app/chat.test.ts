import { expect, test, vi } from 'vitest';
import { say } from '../../src/frontend/locale';
import {
  broken,
  fails,
  fakeCrew,
  handback,
  limited,
  never,
  openChat,
  recordedRuns,
  reply,
  type Turn,
} from '../support';

test('통역 answers in its own Claude session and runs on the model chosen last', async () => {
  const streamed: string[] = [];
  const { store, fake, chat, p, s } = openChat(
    { 통역: [reply('파일은 README.md 하나입니다.'), reply('README.md라고 했습니다.')] },
    {
      emit: (channel, payload) => {
        const delta = (payload as { delta?: string }).delta;
        if (channel === 'stream' && delta) streamed.push(delta);
      },
    },
  );

  await chat.send(s.id, '이 폴더에 무슨 파일 있어?');
  store.updateMember(store.readMember(p.id, 'interpreter').id, { model: 'haiku' });
  await chat.send(s.id, '방금 뭐라고 했지?');

  expect(store.listMessages(s.id).map((m) => [m.author, m.text])).toEqual([
    ['user', '이 폴더에 무슨 파일 있어?'],
    ['secretary', '파일은 README.md 하나입니다.'],
    ['user', '방금 뭐라고 했지?'],
    ['secretary', 'README.md라고 했습니다.'],
  ]);
  expect(streamed).toEqual(['파일은 README.md 하나입니다.', 'README.md라고 했습니다.']);
  expect(fake.calls.map((c) => [c.options.resume, c.options.model, c.options.cwd])).toEqual([
    [undefined, 'sonnet', p.path],
    [undefined, 'haiku', p.path],
  ]);
  expect(recordedRuns(store, s.id).map((r) => [r.model, r.status, r.costUsd])).toEqual([
    ['sonnet', 'done', 0.01],
    ['haiku', 'done', 0.01],
  ]);
});

test('pictures go to 통역 before the words, stay with the message, and may go without words, which name no session', async () => {
  const { store, fake, chat, s } = openChat({ 통역: [reply('고양이네요.'), reply('같은 고양이네요.')] });
  const png = { mediaType: 'image/png' as const, data: 'aGk=' };

  await chat.send(s.id, '', [png]);
  await chat.send(s.id, '이거 뭐야?', [png]);

  // The first turn carries the memory and wiki index; the resumed one already holds them
  const [one, two] = fake.calls.map((c) => c.prompt);
  expect([one.startsWith('[image]\n# Your memory'), two]).toEqual([true, '[image]\n이거 뭐야?']);
  expect(store.listMessages(s.id).map((m) => [m.author, m.text, m.imageCount])).toEqual([
    ['user', '', 1],
    ['secretary', '고양이네요.', 0],
    ['user', '이거 뭐야?', 1],
    ['secretary', '같은 고양이네요.', 0],
  ]);
  const [first] = store.listMessages(s.id);
  expect([store.readImage(first.id, 0), store.readImage(first.id, 1)]).toEqual([png, null]);
  expect(store.listSessions(s.projectId)[0].title).toBe('이거 뭐야?');
});

test("통역's replies and cards reach the notification feed, so a user in another window hears of them", async () => {
  const notes: unknown[] = [];
  const { store, chat, s } = openChat(
    { 통역: [reply('끝났습니다.')] },
    { emit: (channel, payload) => channel === 'notify' && notes.push(payload) },
  );
  await chat.send(s.id, '어떻게 됐어?');
  void chat.questions.choose(s.id, { code: 'card.whichTask' }, ['#1', '#2']);
  expect(notes).toEqual([
    { sessionId: s.id, text: '끝났습니다.', say: null },
    { sessionId: s.id, questionId: store.listWaiting()[0].id, say: { code: 'card.whichTask' } },
  ]);
});

test('a message said while 통역 is answering keeps the chat showing 통역 at work after the first reply', async () => {
  let release = () => {};
  const held: Turn = (p, o) => new Promise((r) => (release = () => r(reply('첫 답', 's')(p, o) as never)));
  const streams: { delta?: string; done?: boolean }[] = [];
  const { store, fake, chat, s } = openChat(
    { 통역: [held, reply('둘째 답', 's')] },
    { emit: (channel, payload) => channel === 'stream' && streams.push(payload as never) },
  );
  const first = chat.send(s.id, '하나');
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
  await chat.send(s.id, '둘');
  release();
  await first;
  const ends = streams.filter((e) => e.done || e.delta === '');
  // After the first reply the thinking state comes back; after the last one it ends
  expect(ends.map((e) => (e.done ? 'done' : 'thinking'))).toEqual(['done', 'thinking', 'done']);
  expect(store.listMessages(s.id).map((m) => m.text)).toEqual(['하나', '둘', '첫 답', '둘째 답']);
});

test('stopping 통역 mid-answer ends that run, closes the card it left open, and says so in the chat', async () => {
  const { store, chat, s } = openChat({ 통역: [never] });
  const answering = chat.send(s.id, '길게 설명해줘');
  await vi.waitFor(() => expect(chat.runs.live(s.id)).toBeDefined());
  const picked = chat.questions.choose(s.id, { code: 'card.redo', change: '' }, ['#1', '#2']);
  await chat.runs.live(s.id)!.stop();
  await answering;
  expect(await picked).toBe('cancel');
  expect(
    store
      .listMessages(s.id)
      .map((m) => m.question?.answer ?? (m.say && say(m.say)))
      .slice(-2),
  ).toEqual(['cancel', '답변을 멈췄습니다.']);
});

test('an error before 통역 can run is said in the chat instead of leaving 통역 answering', async () => {
  const { store, chat, s } = openChat({}, { sdk: broken });
  await chat.send(s.id, '안녕');
  expect(say(store.listMessages(s.id).at(-1)!.say!)).toBe('답하는 중 오류가 났습니다: SDK를 불러오지 못함');
});

test('a new session (/clear) starts an empty 통역 on the same crew while the old session works on; deleting counts what goes', async () => {
  let release = () => {};
  const held: Turn = (p, o) =>
    new Promise((r) => (release = () => r(handback('r', { summary: '조사 끝' })(p, o) as never)));
  const {
    store,
    fake,
    chat,
    p,
    s: old,
  } = openChat(
    { 조사: [held], 통역: [reply('새 세션입니다', 'claude-new'), reply('보고', 'claude-old')] },
    { files: { 'a.md': 'x' } },
  );
  store.updateMember(store.readMember(p.id, 'researcher').id, { model: 'haiku' });
  const task = chat.tasks.start(old.id, 'research', '조사', 'r');
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1));

  const next = chat.createSession(p.id);
  await chat.send(next.id, '안녕');
  expect(fake.calls[1].options.resume).toBeUndefined();
  expect(store.readMember(p.id, 'researcher').model).toBe('haiku');
  release();
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));

  const impact = store.impact({ sessionId: old.id });
  expect(impact).toEqual({
    sessions: 1,
    tasks: 1,
    events: store.listEvents(old.id).length,
    messages: store.listMessages(old.id).length,
  });
  chat.deleteSession(old.id);
  expect(store.listSessions(p.id).map((x) => x.id)).toEqual([next.id]);
  chat.removeProject(p.id);
  expect(store.listProjects()).toEqual([]);
});

test('each change to the record is announced by the part that made it, whether the window or 통역 asked', () => {
  const changed: { topic: string; sessionId?: number }[] = [];
  const { store, chat, p, s } = openChat(
    {},
    { emit: (channel, change) => channel === 'changed' && changed.push(change as (typeof changed)[number]) },
  );
  const said = (act: () => unknown) => {
    changed.length = 0;
    act();
    return [...new Set(changed.map((c) => c.topic))];
  };
  const coder = store.readMember(p.id, 'coder');
  expect(said(() => chat.setMode(p.id, 'auto'))).toEqual(['projects']);
  const next = chat.createSession(p.id);
  expect(said(() => chat.renameSession(next.id, '이름'))).toEqual(['sessions']);
  // A message names its session, so a window showing another one leaves its list alone
  expect(said(() => chat.post(next.id, '네'))).toEqual(['messages']);
  expect(changed).toEqual([{ topic: 'messages', sessionId: next.id }]);
  expect(said(() => chat.deleteSession(s.id))).toEqual(['sessions']);
  expect(said(() => chat.members.update(coder.id, { nickname: '망치' }))).toEqual(['members']);
  expect(said(() => chat.members.setPermissions(coder.id, { tools: ['read'] }))).toEqual(['members']);
  expect(said(() => chat.removeProject(p.id))).toEqual(['sessions', 'projects']);
});

test('a session deleted while 통역 answers takes no failure message, and the send settles quietly', async () => {
  const { store, chat, s } = openChat({ 통역: [never] });
  const sent = chat.send(s.id, '안녕');
  await vi.waitFor(() => expect(chat.runs.live(s.id)).toBeTruthy());
  chat.deleteSession(s.id);
  await expect(sent).resolves.toBeUndefined();
  expect(store.hasSession(s.id)).toBe(false);
});

const texts = (chat: ReturnType<typeof openChat>) =>
  chat.store.listMessages(chat.s.id).map((m) => m.say?.code ?? m.text);

test('a request the service turns down is told by its cause, never as an answer, and Send again asks it once more', async () => {
  const lifts = Math.floor(Date.now() / 1000) + 60;
  const at = openChat({
    통역: [
      fails('Not logged in · Please run /login', { error: 'authentication_failed' }),
      fails('Credit balance is too low', { error: 'billing_error', status: 400 }),
      fails('API Error: 529', { error: 'overloaded', status: 529 }),
      limited(lifts),
      fails('odd', { error: 'invalid_request', status: 400 }),
      reply('답'),
    ],
  });
  await at.chat.send(at.s.id, '안녕');
  for (let n = 0; n < 5; n++) await at.chat.retry(at.s.id);
  expect(texts(at)).toEqual([
    '안녕',
    'chat.noLogin',
    'chat.billing',
    'chat.overloaded',
    'chat.limit',
    'chat.error',
    '답',
  ]);
  const says = at.store.listMessages(at.s.id).flatMap((m) => (m.say ? [m.say] : []));
  expect(says[3].until).toBe(lifts * 1000);
  expect(says[4].error).toBe('odd');
  expect(at.fake.calls.at(-1)!.prompt).toContain('안녕');
});

test('what was already said before a failure stays, above the line that tells it', async () => {
  const at = openChat({
    통역: [fails('API Error: 529', { error: 'overloaded', status: 529, said: '먼저 살펴볼게요.' })],
  });
  await at.chat.send(at.s.id, '안녕');
  expect(texts(at)).toEqual(['안녕', '먼저 살펴볼게요.', 'chat.overloaded']);
});

test('a report that could not be given names its task, keeps its files under it, and Send again gives it', async () => {
  const at = openChat({ 통역: [limited(), reply('보고')] });
  const { store, chat, s } = at;
  const { id } = store.createTask({
    sessionId: s.id,
    kind: 'research',
    title: '검색',
    request: 'r',
    workflow: chat.workflows.shipped[0],
  });
  for (const status of ['running', 'done'] as const) store.writeTaskStatus(id, status, '', { code: 'task.done' });
  await chat.tasks.tellAgain(id);
  const failed = store.listMessages(s.id).at(-1)!;
  expect([failed.taskId, say(failed.say!)]).toEqual([
    id,
    '검색 업무의 결과를 전하지 못했습니다. 모델 사용 한도에 도달해 답하지 못했습니다. 한도가 풀린 뒤 다시 시도해 주세요.',
  ]);
  await chat.retry(s.id);
  expect(store.listMessages(s.id).at(-1)).toMatchObject({ text: '보고', taskId: id });
});

// An answer held back until the test lets it go
function holding(text: string) {
  let release = () => {};
  const turn: Turn = (p, o) => new Promise((r) => (release = () => r(reply(text, 's')(p, o) as never)));
  return { turn, release: () => release() };
}

test('reports that come while 통역 answers each get a run of their own, and what the user says between them joins the live one', async () => {
  const [first, one] = [holding('첫 답'), holding('보고 1')];
  const at = openChat({ 통역: [first.turn, one.turn, reply('끼어든 말의 답', 's'), reply('보고 2', 's')] });
  const { store, fake, chat, s } = at;
  const [a, b] = ['하나', '둘'].map((title) =>
    store.createTask({ sessionId: s.id, kind: 'research', title, request: 'r', workflow: chat.workflows.shipped[0] }),
  );
  const answering = chat.send(s.id, '질문');
  await vi.waitFor(() => expect(fake.calls).toHaveLength(1));
  const reports = [chat.tell(s.id, '[Task 1]', [], a.id), chat.tell(s.id, '[Task 2]', [], b.id)];
  first.release();
  await answering;
  await vi.waitFor(() => expect(fake.calls).toHaveLength(2));
  await chat.send(s.id, '그리고');
  one.release();
  await Promise.all(reports);
  expect(store.listMessages(s.id).map((m) => [m.text, m.taskId])).toEqual([
    ['질문', null],
    ['첫 답', null],
    ['그리고', null],
    ['보고 1', a.id],
    ['끼어든 말의 답', null],
    ['보고 2', b.id],
  ]);
});

test('a stop ends the answer under way and not the report waiting behind it; a deleted session takes no report', async () => {
  const at = openChat({ 통역: [never, reply('보고'), never] });
  const { store, chat, s } = at;
  const task = store.createTask({
    sessionId: s.id,
    kind: 'research',
    title: 't',
    request: 'r',
    workflow: chat.workflows.shipped[0],
  });
  const answering = chat.send(s.id, '질문');
  await vi.waitFor(() => expect(chat.runs.live(s.id)).toBeDefined());
  const report = chat.tell(s.id, '[Task]', [], task.id);
  await chat.runs.live(s.id)!.stop();
  await Promise.all([answering, report]);
  expect(store.listMessages(s.id).map((m) => [m.say?.code ?? m.text, m.taskId])).toEqual([
    ['질문', null],
    ['chat.stopped', null],
    ['보고', task.id],
  ]);

  const again = chat.send(s.id, '또');
  await vi.waitFor(() => expect(chat.runs.live(s.id)).toBeDefined());
  const late = chat.tell(s.id, '[Task]', [], task.id);
  chat.deleteSession(s.id);
  await expect(Promise.all([again, late])).resolves.toBeDefined();
  expect(at.fake.calls).toHaveLength(3);
});

// 통역 puts a card to the user and answers with what comes back
const asking = (fake: () => ReturnType<typeof fakeCrew>): Turn => {
  return async (p, o) => {
    const out = (await fake().tools.get('ask_user')!({ question: '어느 쪽?', options: ['화면', '서버'] })) as {
      content: { text: string }[];
    };
    return reply(out.content[0].text)(p, o) as never;
  };
};

test("words typed while 통역's own card is open answer it, close its other cards but no approval, and are answered once", async () => {
  const at = openChat({ 통역: [asking(() => at.fake)] });
  const { store, chat, s, p } = at;
  const answering = chat.send(s.id, '고쳐줘');
  await vi.waitFor(() => expect(store.openQuestionIds(s.id, null)).toHaveLength(1));
  const other = chat.questions.choose(s.id, { code: 'card.redo', change: '' }, ['#1', '#2']);
  void chat.runs.guard(store.readMember(p.id, 'interpreter'), p, s.id, null)('Bash', { command: 'npm i' });
  await vi.waitFor(() => expect(store.openQuestionIds(s.id, null)).toHaveLength(3));
  await chat.send(s.id, '둘 다 아니고 게이트웨이에');
  expect(await other).toBe('cancel');
  await vi.waitFor(() =>
    expect(store.listMessages(s.id).at(-1)!.text).toContain('own words: 둘 다 아니고 게이트웨이에'),
  );
  await answering;
  const cards = store.listMessages(s.id).flatMap((m) => (m.question ? [[m.question.kind, m.question.answer]] : []));
  // The approval stayed open until the answer that asked for it was over
  expect(cards).toEqual([
    ['choice', '둘 다 아니고 게이트웨이에'],
    ['choice', 'cancel'],
    ['approval', 'cancel'],
  ]);
  expect(at.fake.calls).toHaveLength(1);
});

test('a picture sent while the card is open closes it and goes to 통역 as a message, since a card takes only words', async () => {
  const at = openChat({ 통역: [asking(() => at.fake), reply('그림 답')] });
  const { store, chat, s } = at;
  const answering = chat.send(s.id, '고쳐줘');
  await vi.waitFor(() => expect(store.openQuestionIds(s.id, null)).toHaveLength(1));
  await chat.send(s.id, '이렇게', [{ mediaType: 'image/png', data: 'aGk=' }]);
  await answering;
  expect(at.fake.calls.at(-1)!.prompt).toBe('[image]\n이렇게');
  expect(store.listMessages(s.id).at(-1)!.text).toBe('그림 답');
});

test('통역 hears once of a task the user undid or put back, with the next message that reaches it', async () => {
  const at = openChat({
    통역: [
      reply('답 1'),
      fails('busy', { error: 'overloaded', status: 529 }),
      reply('답 2'),
      reply('답 3'),
      reply('답 4'),
      reply('답 5'),
    ],
  });
  const { store, fake, chat, s } = at;
  const task = store.createTask({
    sessionId: s.id,
    kind: 'research',
    title: '검색',
    request: 'r',
    workflow: chat.workflows.shipped[0],
  });
  const move = async (code: string) => {
    // The record tells moments apart by the millisecond
    await new Promise((r) => setTimeout(r, 3));
    store.addEvent({
      sessionId: s.id,
      taskId: task.id,
      memberId: null,
      kind: 'revert',
      say: { code, title: '검색', restored: ['a.js'], kept: [] },
      detail: null,
    });
    await new Promise((r) => setTimeout(r, 3));
  };
  await chat.send(s.id, '하나');
  await move('task.reverted');
  await chat.send(s.id, '둘');
  await chat.send(s.id, '셋');
  await chat.send(s.id, '넷');
  await move('task.remade');
  await chat.send(s.id, '다섯');
  const news = fake.calls.map((c) => /\[App\] The user (undid|took the undo)/.exec(c.prompt)?.[1]);
  // The run that failed may never have read it, so it is told again
  expect(news).toEqual([undefined, 'undid', 'undid', undefined, 'took the undo']);
  // An answer that ended just as the words came takes none of them, so they go with the news to a run of their own
  await move('task.reverted');
  vi.spyOn(chat.runs, 'live').mockReturnValueOnce({ say: () => false } as never);
  await chat.send(s.id, '여섯');
  expect(fake.calls.at(-1)!.prompt).toContain('[App] The user undid');
});
