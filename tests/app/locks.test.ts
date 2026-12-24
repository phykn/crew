import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { Locks } from '../../src/backend/app/locks';
import { DiskFiles } from '../../src/backend/adapters/files/files';

const snapshot = (dir: string) => new DiskFiles().snapshot(dir);
import { openChat } from '../support';

test('overlapping writes go in turn and re-read what changed; others run at once', async () => {
  const { store, chat, p, s, project } = openChat({}, { files: { 'a.js': 'a', 'b.js': 'b', 'old.js': 'o' } });
  fs.mkdirSync(path.join(project, 'src'));
  const coder = store.readMember(p.id, 'coder');
  const open = async () => {
    const t = store.createTask({
      sessionId: s.id,
      kind: 'code',
      title: 't',
      request: 'r',
      workflow: chat.workflows.shipped[0],
    });
    store.writeBaseline(t.id, await snapshot(project));
    const policy = chat.runs.policy(coder, p, `task-${t.id}`);
    return (tool: string, input: Record<string, unknown>) => chat.runs.reserve(p, t.id, policy, tool, input);
  };
  const [a, b, c] = [await open(), await open(), await open()];
  const settled = (x: Promise<unknown>) =>
    Promise.race([x.then(() => true), new Promise((r) => setTimeout(() => r(false), 30))]);

  // Same file: the second waits until the first run has ended, then must read the first change
  await expect(a('Write', { file_path: path.join(project, 'a.js') })).resolves.toBeNull();
  const waiting = b('Edit', { file_path: path.join(project, 'a.js') });
  await expect(c('Write', { file_path: path.join(project, 'b.js') })).resolves.toBeNull();
  expect(await settled(waiting)).toBe(false);
  fs.writeFileSync(path.join(project, 'a.js'), 'a2');
  await chat.runs.locksOf(p).release(1);
  await expect(waiting).resolves.toContain('a.js changed');
  await expect(b('Edit', { file_path: path.join(project, 'a.js') })).resolves.toBeNull();
  // Its own edit is not someone else's change when a shell call then reserves the whole folder
  await chat.runs.locksOf(p).release(3);
  fs.writeFileSync(path.join(project, 'a.js'), 'a3');
  await expect(b('Bash', { command: 'python -m unittest' })).resolves.toBeNull();

  // A folder and a file under it, and both ends of a move, overlap
  await chat.runs.locksOf(p).release(2);
  await expect(a('Bash', { command: 'mkdir src/lib' })).resolves.toBeNull();
  const under = b('Write', { file_path: path.join(project, 'src', 'lib', 'x.js') });
  const moved = c('Bash', { command: 'mv src/lib/old.js old.js' });
  expect([await settled(under), await settled(moved)]).toEqual([false, false]);
  await chat.runs.locksOf(p).release(1);
  await expect(under).resolves.toBeNull();
});

test('a task stopped while its write waits keeps nothing: the wait ends unanswered and the next task gets the file', async () => {
  const { chat, p, project } = openChat({}, { files: { 'a.js': 'a' } });
  const locks = chat.runs.locksOf(p);
  const file = path.join(fs.realpathSync(project), 'a.js');
  const [one, two, three] = [1, 2, 3];
  await locks.reserve(one, [file], () => {});
  const waiting = locks.reserve(two, [file], () => {});
  locks.cancel(two);
  await expect(waiting).resolves.toBe('cancelled');
  await locks.release(one);
  expect(locks.held.has(two)).toBe(false);
  await expect(locks.reserve(three, [file], () => {})).resolves.toBe('ok');
});

test('tasks waiting on each other in a ring are told so, however many stand in it', async () => {
  const locks = new Locks('/x', new DiskFiles(), () => ({}));
  const none = () => {};
  const at = (name: string) => [path.resolve('/x', name)];
  for (const [id, name] of [
    [1, 'a'],
    [2, 'b'],
    [3, 'c'],
  ] as const)
    await locks.reserve(id, at(name), none);
  void locks.reserve(1, at('b'), none);
  void locks.reserve(2, at('c'), none);
  await expect(locks.reserve(3, at('a'), none)).resolves.toBe('deadlock');
  // A fourth, whom nobody waits for, only waits its turn
  const fourth = locks.reserve(4, at('a'), none);
  locks.cancel(4);
  await expect(fourth).resolves.toBe('cancelled');
});

test('a ring that closes only once a path is taken is broken too', async () => {
  const locks = new Locks('/x', new DiskFiles(), () => ({}));
  const none = () => {};
  const at = (name: string) => [path.resolve('/x', name)];
  await locks.reserve(2, at('p/b'), none);
  await locks.reserve(3, at('p/q'), none);
  const third = locks.reserve(3, at('p'), none);
  const first = locks.reserve(1, at('p/q'), none);
  await expect(locks.reserve(1, at('p/r'), none)).resolves.toBe('ok');
  await expect(Promise.race([first, third])).resolves.toBe('deadlock');
});

test("a task's own write is not let through while its shell call still looks over the project", async () => {
  const { store, chat, p, s, project } = openChat({}, { files: { 'a.js': 'a', 'b.js': 'b' } });
  const coder = store.readMember(p.id, 'coder');
  const [workflow] = chat.workflows.shipped;
  const t = store.createTask({ sessionId: s.id, kind: 'code', title: 't', request: 'r', workflow });
  store.writeBaseline(t.id, await snapshot(project));
  const call = (tool: string, input: Record<string, unknown>) =>
    chat.runs.reserve(p, t.id, chat.runs.policy(coder, p, `task-${t.id}`), tool, input);
  const order: string[] = [];
  const hashes = chat.files.hashes.bind(chat.files);
  chat.files.hashes = async (root, paths) => {
    const whole = paths.includes(root);
    // Looking over the whole project takes the longer
    await new Promise((r) => setTimeout(r, whole ? 40 : 1));
    const out = await hashes(root, paths);
    if (whole) order.push('looked');
    return out;
  };
  const shell = call('Bash', { command: 'npm test' });
  const write = call('Write', { file_path: path.join(project, 'a.js') }).then((said) => {
    order.push('wrote');
    fs.writeFileSync(path.join(project, 'a.js'), 'a2');
    return said;
  });
  expect(await Promise.all([shell, write])).toEqual([null, null]);
  expect(order).toEqual(['looked', 'wrote']);
});
