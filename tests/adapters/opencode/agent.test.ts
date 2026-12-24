import path from 'node:path';
import { expect, test } from 'vitest';
import { gateCalls, guardCalls, seenCall, toolWaitError } from '../../../src/backend/adapters/opencode/agent';

// The project folder as this platform writes it, so a path the code resolves compares the same on Windows
const p = path.resolve('/p');
const under = (...parts: string[]) => path.join(p, ...parts);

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
    guardCalls(a, input, p, ['notes', 'my.web', 'app', 'app_store'], ['app']);
  expect(at(ask('read', ['x']))).toEqual([]);
  // A call whose reach cannot be told is refused, not let through
  expect(at(ask('edit'))).toBeNull();
  // OpenCode 1's patch lists each file by full path, a move naming both ends, and joins them all in filepath
  const files = [
    { filePath: under('out', 'a.md'), relativePath: 'out/a.md', type: 'update', patch: '@@ -1 +1 @@' },
    {
      filePath: under('src', 'x.ts'),
      relativePath: 'src/x.ts',
      type: 'move',
      movePath: under('src', 'y.ts'),
      patch: '@@ -1 +1 @@',
    },
  ];
  expect(at(ask('edit', ['out/a.md', 'src/x.ts'], { filepath: 'out/a.md, src/x.ts', files }))).toEqual([
    ['Edit', { file_path: under('out', 'a.md') }],
    ['Edit', { file_path: under('src', 'x.ts') }],
    ['Edit', { file_path: under('src', 'y.ts') }],
  ]);
  // The app's own servers judge their calls themselves, and a user's server is told apart by its whole name
  expect(at(ask('app_open'))).toEqual([]);
  expect(at(ask('app_store_buy'), { n: 1 })).toEqual([['mcp__app_store__buy', { n: 1 }]]);
  // OpenCode 1 names the file in its metadata, 2 in a file list, both relative to the folder
  expect(
    at(ask('edit', ['a.txt'], { filepath: under('a.txt') }), {
      filePath: under('a.txt'),
      oldString: 'x',
    }),
  ).toEqual([['Edit', { file_path: under('a.txt') }]]);
  expect(
    at(ask('edit', ['b.txt'], { files: [{ file: 'b.txt' }] }), {
      filePath: 'b.txt',
      content: 'hi',
    }),
  ).toEqual([['Write', { file_path: under('b.txt') }]]);
  // OpenCode 2 says only the diff, which starts from nothing for a new file
  const patch = (from: string) => ({
    files: [{ file: 'c.txt', patch: `--- c.txt\n+++ c.txt\n@@ ${from} +1 @@\n+hi` }],
  });
  expect(at(ask('edit', ['c.txt'], patch('-0,0')))).toEqual([['Write', { file_path: under('c.txt') }]]);
  expect(at(ask('edit', ['c.txt'], patch('-1')))).toEqual([['Edit', { file_path: under('c.txt') }]]);
  expect(at(ask('webfetch', [], { url: 'https://a' }))).toEqual([['WebFetch', { url: 'https://a' }]]);
  expect(at(ask('my_web_get'), { q: 1 })).toEqual([['mcp__my.web__get', { q: 1 }]]);
  expect(at(ask('notes_save_all'), { t: 'x' })).toEqual([['mcp__notes__save_all', { t: 'x' }]]);
  expect(at(ask('mystery'), { a: 1 })).toEqual([['mystery', { a: 1 }]]);
  expect(at(ask('read', ['mcp:notes:file://a']))).toBeNull();
  expect(at(ask('edit', [under('wt')]), { directory: under('wt'), force: true })).toBeNull();
});

test('the gate judges the shell and any tool that never asks, and leaves the rest to their asks', () => {
  expect(gateCalls('bash', { command: 'cd . > x' }, p, [], [])).toEqual([['Bash', { command: 'cd . > x' }]]);
  expect(gateCalls('bash', {}, p, [], [])).toBeNull();
  // A command run from another folder would write where the guard does not look
  expect(gateCalls('bash', { command: 'echo x > r.md', workdir: '/elsewhere' }, p, [], [])).toBeNull();
  expect(gateCalls('bash', { command: 'ls', workdir: p }, p, [], [])).toEqual([['Bash', { command: 'ls' }]]);
  expect(gateCalls('edit', { filePath: 'a' }, p, [], [])).toEqual([]);
  expect(gateCalls('read_mcp_resource', { server: 'notes', uri: 'x' }, p, ['notes'], [])).toBeNull();
  expect(gateCalls('notes_save', {}, p, ['notes'], [])).toEqual([]);
  expect(gateCalls('my_tool', { a: 1 }, p, ['notes'], [])).toEqual([['my_tool', { a: 1 }]]);
  // A custom tool that only looks like a server's never asks
  expect(gateCalls('notes_push', { a: 1 }, p, ['notes'], ['read', 'notes_push'])).toEqual([['notes_push', { a: 1 }]]);
});

test("OpenCode's calls are told to the window by the names it knows, a server's by the server and crew's own shell as a command", () => {
  expect(seenCall('read', { filePath: 'src/a.ts' }, [])).toEqual([
    'Read',
    { filePath: 'src/a.ts', file_path: 'src/a.ts' },
  ]);
  expect(seenCall('bash', { command: 'ls' }, [])).toEqual(['Bash', { command: 'ls' }]);
  expect(seenCall('crew_wiki_read', { title: 't' }, ['crew'])).toEqual(['mcp__crew__wiki_read', { title: 't' }]);
  expect(seenCall('crew_shell_run', { command: 'ls' }, ['crew'])).toEqual(['Bash', { command: 'ls' }]);
  expect(seenCall('my_tool', {}, ['crew'])).toEqual(['my_tool', {}]);
});
