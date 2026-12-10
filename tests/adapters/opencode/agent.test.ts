import { expect, test } from 'vitest';
import { guardCalls, toolWaitError } from '../../../src/backend/adapters/opencode/agent';

test('names the tools that never connected when the wait times out', async () => {
  const timeout = AbortSignal.timeout(20);
  await new Promise((resolve) => timeout.addEventListener('abort', resolve, { once: true }));
  expect(toolWaitError(timeout, ['crew', 'app'])?.message).toBe(
    'OpenCode did not connect to the crew tools (crew, app) within 60 seconds',
  );
});

test('leaves a stopped run and other failures alone', () => {
  const stopped = new AbortController();
  stopped.abort();
  expect(toolWaitError(stopped.signal, ['crew'])).toBeUndefined();
  const idle = new AbortController();
  expect(toolWaitError(idle.signal, ['crew'])).toBeUndefined();
});

test("says OpenCode's asks as the calls the crew's guard knows, from either version", () => {
  const ask = (action: string, resources: string[] = [], metadata: Record<string, unknown> = {}) => ({
    action,
    resources,
    metadata,
  });
  const at = (a: ReturnType<typeof ask>, input: Record<string, unknown> = {}) =>
    guardCalls(a, input, '/p', ['notes', 'my.web']);
  expect(at(ask('read', ['x']))).toEqual([]);
  expect(at(ask('task'))).toBeNull();
  // OpenCode 1 names the file in its metadata, 2 in a file list, both relative to the folder
  expect(
    at(ask('edit', ['a.txt'], { filepath: '/p/a.txt' }), {
      filePath: '/p/a.txt',
      oldString: 'x',
    }),
  ).toEqual([['Edit', { file_path: '/p/a.txt' }]]);
  expect(
    at(ask('edit', ['b.txt'], { files: [{ file: 'b.txt' }] }), {
      filePath: 'b.txt',
      content: 'hi',
    }),
  ).toEqual([['Write', { file_path: '/p/b.txt' }]]);
  // OpenCode 2 says only the diff, which starts from nothing for a new file
  const patch = (from: string) => ({
    files: [{ file: 'c.txt', patch: `--- c.txt\n+++ c.txt\n@@ ${from} +1 @@\n+hi` }],
  });
  expect(at(ask('edit', ['c.txt'], patch('-0,0')))).toEqual([['Write', { file_path: '/p/c.txt' }]]);
  expect(at(ask('edit', ['c.txt'], patch('-1')))).toEqual([['Edit', { file_path: '/p/c.txt' }]]);
  expect(at(ask('bash', ['echo *'], { command: 'echo hi > o.txt' }))).toEqual([
    ['Bash', { command: 'echo hi > o.txt' }],
  ]);
  expect(at(ask('shell', ['echo hi > o.txt']))).toEqual([['Bash', { command: 'echo hi > o.txt' }]]);
  expect(at(ask('webfetch', [], { url: 'https://a' }))).toEqual([['WebFetch', { url: 'https://a' }]]);
  expect(at(ask('my_web_get'), { q: 1 })).toEqual([['mcp__my.web__get', { q: 1 }]]);
  expect(at(ask('notes_save_all'), { t: 'x' })).toEqual([['mcp__notes__save_all', { t: 'x' }]]);
  expect(at(ask('mystery'), { a: 1 })).toEqual([['mystery', { a: 1 }]]);
});
