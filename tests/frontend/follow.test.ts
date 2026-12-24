import { expect, test, vi } from 'vitest';
import { follow } from '../../src/frontend/api';

// The window's door to the main process, whose changes the test announces by hand
function door() {
  const listeners = new Set<(p: unknown) => void>();
  vi.stubGlobal('window', {
    crew: { on: (_channel: string, fn: (p: unknown) => void) => (listeners.add(fn), () => listeners.delete(fn)) },
  });
  return { change: (topic: string, sessionId = 1) => listeners.forEach((fn) => fn({ topic, sessionId })), listeners };
}

test('changes that come while a read is under way share the next one, and the last read is always newer than the last change', async () => {
  const { change, listeners } = door();
  const replies: ((n: number) => void)[] = [];
  const read = vi.fn(() => new Promise<number>((done) => replies.push(done)));
  const seen: number[] = [];
  const stop = follow(
    read,
    (n) => seen.push(n),
    (t) => t === 'tasks',
    1,
  );
  for (let i = 0; i < 5; i++) change('tasks');
  change('messages');
  change('tasks', 2);
  expect(read).toHaveBeenCalledTimes(1);
  replies[0](1);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  replies[1](2);
  await vi.waitFor(() => expect(seen).toEqual([1, 2]));
  expect(read).toHaveBeenCalledTimes(2);
  // A reply that lands after the screen moved on is dropped
  change('tasks');
  stop();
  replies[2](3);
  await Promise.resolve();
  expect(seen).toEqual([1, 2]);
  expect(listeners.size).toBe(0);
});

test('a read that fails does not stop later changes from being read', async () => {
  const { change } = door();
  const told = vi.spyOn(console, 'error').mockImplementation(() => {});
  const read = vi.fn().mockRejectedValueOnce(new Error('gone')).mockResolvedValue(7);
  const seen: number[] = [];
  follow(
    read,
    (n: number) => seen.push(n),
    () => true,
  );
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await new Promise((done) => setTimeout(done));
  change('tasks');
  await vi.waitFor(() => expect(seen).toEqual([7]));
  expect(told).toHaveBeenCalledOnce();
});
