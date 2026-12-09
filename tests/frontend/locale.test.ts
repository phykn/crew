import { afterEach, expect, test } from 'vitest';
import type { Say } from '../../src/shared';
import { setLang } from '../../src/frontend/lang';
import { say } from '../../src/frontend/locale';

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

test('an approval card asked in Korean names the starting nickname in English once the window switches', () => {
  setLang('en');
  expect(say(card('지안'))).toMatch(/^Coder Jian wants to read a web page\./);
});

test('a nickname the user gave stays as it was written', () => {
  setLang('en');
  expect(say(card('민수'))).toMatch(/^Coder 민수 wants to/);
});
