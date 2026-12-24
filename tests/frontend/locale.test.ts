import { afterEach, expect, test } from 'vitest';
import type { Say } from '../../src/shared';
import { setLang } from '../../src/frontend/lang';
import { acting, menuWords, say } from '../../src/frontend/locale';

// setLang marks the page's language, which the window has and this test does not
(globalThis as { document?: unknown }).document = { documentElement: {} };
afterEach(() => setLang('ko'));

const card = (nickname: string) =>
  ({
    code: 'card.approval',
    role: 'coder',
    nickname,
    reason: { code: 'reason.tool', tool: 'WebFetch' },
    what: '',
  }) as Say;

test('every line of the menu has its words in both languages', () => {
  for (const [lang, file] of [
    ['ko', '파일'],
    ['en', 'File'],
  ] as const) {
    setLang(lang);
    const words = menuWords();
    expect(words.file).toBe(file);
    // A word the dictionary lacks shows as its own key
    expect(Object.entries(words).filter(([key, word]) => key === word)).toEqual([]);
  }
});

test('an approval card asked in Korean names the starting nickname in English once the window switches', () => {
  setLang('en');
  expect(say(card('지안'))).toMatch(/^Coder Jian wants to read a web page\./);
});

test('a nickname the user gave stays as it was written', () => {
  setLang('en');
  expect(say(card('민수'))).toMatch(/^Coder 민수 wants to/);
});

test('a usage limit says until when: the time today, with the date on another day, and nothing when it is not known', () => {
  const noon = new Date();
  noon.setHours(12, 5, 0, 0);
  const later = new Date(noon);
  later.setDate(later.getDate() + 2);
  expect(say({ code: 'chat.limit', until: noon.getTime() })).toContain(' 12:05까지');
  expect(say({ code: 'task.limit', title: 't', until: later.getTime() })).toMatch(/\d\d-\d\d 12:05까지/);
  expect(say({ code: 'chat.limit', until: null })).toContain('한도가 풀린 뒤');
  setLang('en');
  expect(say({ code: 'chat.limit', until: noon.getTime() })).toContain('until 12:05');
});

test('a login or key OpenCode was refused is told as its own, not as Claude’s', () => {
  expect(say({ code: 'chat.noLogin' })).toContain('Claude');
  expect(say({ code: 'chat.badKey', engine: 'opencode' })).toContain('OpenCode');
  expect(say({ code: 'task.blocked', title: '검색', why: { code: 'chat.billing' } })).toMatch(/^검색 업무 멈춤: 잔액/);
});

test('a failure recorded before it named its last error still reads whole', () => {
  expect(say({ code: 'retries', step: '계획', n: 3 })).toBe('계획이 3번 다시 시도해도 실패했습니다');
});

test('what a member is doing names files and searches, never a command, and an address by its site alone', () => {
  expect(acting({ kind: 'read', what: 'package.json' })).toBe('package.json 읽는 중');
  expect(acting({ kind: 'edit', what: 'src/frontend/components/deep/Chat.tsx' })).toBe('…/deep/Chat.tsx 고치는 중');
  expect(acting({ kind: 'edit', what: 'src/frontend/components/deep/Chat.tsx' }, true)).toContain('src/frontend/');
  expect(acting({ kind: 'shell', what: 'TOKEN=abc npm test' })).toBe('명령 실행하는 중');
  expect(acting({ kind: 'web', what: 'https://example.com/a?key=secret' })).toBe('example.com 보는 중');
  expect(acting({ kind: 'web', what: 'electron 창 크기' })).toBe('웹에서 electron 창 크기 찾는 중');
  expect(acting({ kind: 'ask', what: 'tester' })).toBe('시험에게 묻는 중');
  expect(acting({ kind: 'tool', what: 'crew start_task' })).toBe('업무 맡기는 중');
  expect(acting({ kind: 'tool', what: 'app app_read' })).toBe('앱 다루는 중');
  // Another server's tool that happens to share a name is still named by its server
  expect(acting({ kind: 'tool', what: 'browser read' })).toBe('browser 사용하는 중');
});
