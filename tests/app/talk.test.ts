import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import type { TalkLine } from '../../src/backend/app/talk';
import { handback, never, openChat, reply, startChange, type Turn } from '../support';

const pass = handback('claude-c', { summary: '통과', verdict: 'pass', checks: ['npm test'] });
const answer = (text: string, change?: string) => reply(text, 'claude-side', { reply: text, change });
const writes = (folder: () => string, body: string, turn: Turn): Turn => {
  return (prompt, options) => {
    fs.writeFileSync(path.join(folder(), 'a.js'), body);
    return turn(prompt, options);
  };
};
const said = (lines: TalkLine[]) =>
  lines.map((l) =>
    l.kind === 'step'
      ? `${l.who.base}: ${l.step}`
      : l.kind === 'news'
        ? l.say.code
        : l.kind === 'card'
          ? `card: ${l.question.answer}`
          : `${l.kind}: ${l.text}`,
  );

function finished(more: { 코드?: Turn[]; 검사?: Turn[] } = {}) {
  let folder = '';
  const at = openChat({
    '코드 작성': [writes(() => folder, 'v1', handback('claude-d', { summary: '고침' })), ...(more.코드 ?? [])],
    '코드 검토': [pass, ...(more.검사 ?? [])],
    시험: [pass, ...(more.검사 ?? [])],
    리드: [reply('끝'), reply('끝'), reply('끝')],
    기록: [reply('1'), reply('2'), reply('3')],
  });
  folder = at.project;
  return at;
}

test('a question in a finished task is answered by who made it, and the task stays finished', async () => {
  const { chat, store, s, fake } = finished({ 코드: [answer('빈 값도 다루려고요.')] });
  const task = startChange(chat, s.id, '검색', '빈 검색어');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  await chat.talk.say(task.id, '왜 이렇게 했어?');
  expect(store.readTask(task.id).status).toBe('done');
  const { lines, answering } = chat.talk.read(task.id);
  expect(answering).toBeNull();
  expect(said(lines)).toEqual([
    'request: 빈 검색어',
    'coder: 코드 작성',
    'reviewer: 코드 검토',
    'tester: 시험',
    'user: 왜 이렇게 했어?',
    'reply: 빈 값도 다루려고요.',
  ]);
  // From a copy of its session that can change nothing
  const side = fake.calls.findLast((c) => c.role === '코드 작성')!;
  expect(side.options).toMatchObject({ forkSession: true, resume: 'claude-d' });
  // The lead hears of it with the user's next words
  await chat.send(s.id, '고마워');
  expect(fake.calls.at(-1)!.prompt).toContain(`The user said in the window of task #${task.id}: 왜 이렇게 했어?`);
});

test('a change asked for in a finished task reopens it at the step that made it', async () => {
  let folder = '';
  const at = finished({
    코드: [
      answer('파랗게 바꿀게요.', '버튼을 파랗게'),
      writes(() => folder, 'v2', handback('claude-d', { summary: '파랗게' })),
    ],
    검사: [pass],
  });
  const { chat, store, s } = at;
  folder = at.project;
  const task = startChange(chat, s.id, '버튼', '버튼 추가');
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  await chat.talk.say(task.id, '파란색이 좋겠어');
  await vi.waitFor(() => expect(store.listVersions(task.id)).toHaveLength(2));
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'));
  expect(store.readTask(task.id).request).toContain('파란색이 좋겠어');
  // The words show once, though the task's record holds them too
  expect(said(chat.talk.read(task.id).lines).filter((l) => l.includes('파란색이 좋겠어'))).toEqual([
    'user: 파란색이 좋겠어',
  ]);
});

test('words to a task nobody can answer for yet go to the work as they are', async () => {
  const { chat, store, s } = openChat({ '코드 작성': [never], 리드: [reply('끝')] });
  const task = startChange(chat, s.id, '버튼', '버튼 추가');
  await vi.waitFor(() => expect(store.listStepRuns(task.id)).toHaveLength(1));
  await chat.talk.say(task.id, '크게 해줘');
  expect(said(chat.talk.read(task.id).lines)).toEqual(['request: 버튼 추가', 'user: 크게 해줘', 'task.passed']);
  expect(store.readTask(task.id).request).toContain('크게 해줘');
  chat.tasks.stop(task.id);
});

test('the first screen lists the tasks of every session with what waits on the user', async () => {
  const { chat, store, s, p } = openChat({ '코드 작성': [never, never], 리드: [reply('끝')] });
  const one = startChange(chat, s.id, '하나', 'x');
  const two = startChange(chat, store.createSession(p.id).id, '둘', 'x');
  const id = store.addQuestion({
    sessionId: one.sessionId,
    taskId: one.id,
    kind: 'approval',
    say: { code: 'card.approval' },
    options: ['refuse', 'allow'],
    payload: {},
  });
  await vi.waitFor(() => expect(store.listStepRuns(two.id)).toHaveLength(1));
  const { tasks, cards } = chat.talk.board(p.id);
  expect(cards).toEqual([]);
  expect(tasks.map((t) => [t.title, t.card?.id ?? null, t.now?.steps.length]).sort()).toEqual([
    ['둘', null, 3],
    ['하나', id, 3],
  ]);
  chat.tasks.stop(one.id);
  chat.tasks.stop(two.id);
});
