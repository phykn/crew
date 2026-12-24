import { expect, test, vi } from 'vitest';
import type { Store } from '../../../src/backend/adapters/sqlite/store';
import type { Chat } from '../../../src/backend/app/chat';
import { campState } from '../../../src/backend/adapters/electron/camp';
import { createWalkers } from '../../../src/frontend/camp/walkers.js';
import { campScene, doing } from '../../../src/frontend/locale';
import { handback, openChat, reply, type Turn } from '../../support';

const staff = (keys: string[], { working, waiting, done }: ReturnType<typeof campState>) =>
  keys.map((k) => ({
    team: k,
    name: k,
    color: '#fff',
    look: ['hair', 'vest', 'boots'],
    state: waiting[k] ? 'waiting' : working[k] ? 'working' : 'idle',
    step: !!working[k] && 'step' in working[k],
    done: done.includes(k),
    doing: working[k] ? doing(working[k]) : null,
  }));
const openTask = (store: Store, chat: Chat, sessionId: number, projectId: number) =>
  store.createTask({
    sessionId,
    kind: 'code',
    title: '검색',
    request: 'r',
    workflow: chat.workflows.current(projectId, 'code') as never,
  });
const said = (w: ReturnType<typeof createWalkers>, key: string) => w.people.get(key)?.bubble?.text ?? null;

test('the record plays in the camp: assignment, work, request, waiting, failure, report, hire and leave; a late camp replays nothing', async () => {
  let release = () => {};
  const held: Turn = (p, o) =>
    new Promise((r) => (release = () => r(handback('c', { summary: '계획' })(p, o) as never)));
  const { store, fake, chat, p, s } = openChat({
    지휘: [held],
    '코드 검토': [handback('r', { summary: '반려', verdict: 'rework', points: ['x'] })],
    통역: [reply('보고')],
  });
  const keys = ['interpreter', 'conductor', 'reviewer', 'proofreader'];
  const w = createWalkers();
  const late = createWalkers();
  const seen = new Map<ReturnType<typeof createWalkers>, number>();
  const feed = (x: ReturnType<typeof createWalkers>, team = keys) => {
    // Each camp hears only the lines after those it has seen, as the window asks for them
    const st = campState(chat, s.id, seen.get(x));
    seen.set(x, st.last);
    x.applyStaff(staff(team, st));
    // Worded as the window words them
    x.applyLog(st.log.map((l) => ({ ...l, text: campScene(l.scene) })));
    return st;
  };
  feed(w);

  chat.tasks.start(s.id, 'code', '검색', 'r');
  await vi.waitFor(() => expect(fake.calls.some((c) => c.role === '지휘')).toBe(true));
  const st = feed(w);
  expect(st.working.conductor).toMatchObject({ step: '계획' });
  expect(w.people.get('conductor')!.room.doing).toBe('계획 중');
  // 통역 walks over to hand the work out
  expect(w.people.get('interpreter')!.path.at(-1)?.say?.text).toContain('업무 배정');

  const q = chat.questions.choose(s.id, { code: 'card.whichTask' }, ['a', 'b']);
  const card = store.listMessages(s.id).at(-1)!.question!.id;
  // Blocked on the user is told apart from being at work
  expect(feed(w)).toMatchObject({ waiting: { interpreter: card }, working: { conductor: { step: '계획' } } });
  chat.questions.answer(card, 'a');
  await q;

  store.addEvent({
    sessionId: s.id,
    taskId: null,
    memberId: store.readMember(p.id, 'conductor').id,
    kind: 'request',
    say: { code: 'request', from: 'conductor', to: 'proofreader', text: '이름?' },
    detail: JSON.stringify({ requestId: 1, to: store.readMember(p.id, 'proofreader').id }),
  });
  feed(w);
  expect(w.people.get('conductor')!.path.at(-1)?.say?.text).toBe('요청 메모');

  release();
  await vi.waitFor(() => expect(['failed', 'fixing', 'running', 'reviewing']).toContain(store.readTask(1).status));
  await vi.waitFor(() => expect(campState(chat, s.id, 0).log.some((l) => l.scene === 'rework')).toBe(true));
  feed(w);
  expect(said(w, 'reviewer')).toBe('수정 요청');
  store.writeTaskStatus(1, 'done', '', { code: 'task.done', title: '검색' });
  feed(w);
  // The report stays over 통역 for as long as the state says so, and the fire answers it
  expect(campState(chat, s.id).ended).toBe('report');
  expect(w.mood).toMatchObject({ kind: 'report' });

  // Hired walks in, let go walks out
  feed(w, [...keys, 'images']);
  expect(w.people.get('images')).toBeTruthy();
  feed(
    w,
    keys.filter((k) => k !== 'proofreader'),
  );
  expect(w.people.get('proofreader')?.leaving ?? 'gone').toBeTruthy();

  // A camp opened now starts from the record as it is, with no old scene playing
  feed(late);
  expect([...late.people.values()].every((x) => !x.bubble && !x.path.some((q2: { say?: unknown }) => q2.say))).toBe(
    true,
  );
});

test('scenes come from what a line records, not its words: a passing step that mentions 실패 plays nothing, a request to a spaced role plays', () => {
  const { store, chat, p, s } = openChat();
  const writer = store.readMember(p.id, 'writer');
  const advisor = store.readMember(p.id, 'conductor');
  const hb = { summary: '실패 케이스 시험 추가', body: '', verdict: 'pass', points: [], files: [], checks: [] };
  store.addEvent({
    sessionId: s.id,
    taskId: null,
    memberId: advisor.id,
    kind: 'step',
    say: { code: 'step.done', role: 'conductor', step: '계획', verdict: 'pass', summary: '실패 케이스 시험 추가' },
    detail: JSON.stringify(hb),
  });
  store.addEvent({
    sessionId: s.id,
    taskId: null,
    memberId: advisor.id,
    kind: 'request',
    say: { code: 'request', from: 'conductor', to: 'writer', text: '용어집 있나요?' },
    detail: JSON.stringify({ requestId: 1, to: writer.id }),
  });
  const read = campState(chat, s.id, 0);
  expect(read.log.map((l) => [l.who, l.to, l.scene])).toEqual([['conductor', 'writer', 'note']]);
  // Asked with nothing seen yet it tells only where the log ends, and after that only what is new
  expect(campState(chat, s.id)).toMatchObject({ log: [], last: read.last });
  expect(campState(chat, s.id, read.last)).toMatchObject({ log: [], last: read.last });
});

test('a run without a step shows its member at work too: 통역 answering, 기록 keeping the record, a colleague asked', async () => {
  const release: (() => void)[] = [];
  const held: Turn = (p, o) => new Promise((r) => release.push(() => r(reply('답')(p, o) as never)));
  const { chat, store, p, s } = openChat({ 통역: [held], 기록: [held], 조사: [held] });
  const member = (key: string) => store.readMember(p.id, key);
  chat.send(s.id, '안녕');
  const task = openTask(store, chat, s.id, p.id);
  void chat.runs.run(member('librarian'), s.id, null, 'keep');
  void chat.runs.run(member('researcher'), s.id, task.id, 'help');
  await vi.waitFor(() => expect(release).toHaveLength(3));
  const st = campState(chat, s.id);
  expect(st.working).toMatchObject({
    interpreter: { run: 'answer' },
    librarian: { run: 'record' },
    researcher: { run: 'help' },
  });
  expect(Date.now() - Date.parse(st.working.interpreter.since)).toBeLessThan(5000);
  // Only the colleague is on a task, whose log a click opens
  expect(st.tasks).toEqual({ researcher: task.id });
  release.forEach((go) => go());
  await vi.waitFor(() => expect(campState(chat, s.id).working).toEqual({}));
});

test('how the last task ended shows until the user says something or a task moves on', () => {
  const { store, chat, p, s } = openChat();
  const task = openTask(store, chat, s.id, p.id);
  expect(campState(chat, s.id).ended).toBeNull();
  store.writeTaskStatus(task.id, 'failed', '', { code: 'task.fail', why: { code: 'x' } });
  expect(campState(chat, s.id).ended).toBe('failed');
  store.writeTaskStatus(task.id, 'running', '', { code: 'task.resumed' });
  expect(campState(chat, s.id).ended).toBeNull();
  store.writeTaskStatus(task.id, 'done', '', { code: 'task.done', title: '검색' });
  store.addMessage(s.id, 'secretary', '끝났습니다');
  expect(campState(chat, s.id).ended).toBe('report');
  vi.useFakeTimers({ now: Date.now() + 1000 });
  store.addMessage(s.id, 'user', '고마워요');
  vi.useRealTimers();
  expect(campState(chat, s.id).ended).toBeNull();
});
