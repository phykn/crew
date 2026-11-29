import { expect, test } from 'vitest';
import { toolWaitError } from '../../../src/backend/adapters/opencode/agent';

test('names the tools that never connected when the wait times out', async () => {
  const timeout = AbortSignal.timeout(20);
  await new Promise((resolve) => timeout.addEventListener('abort', resolve, { once: true }));
  expect(toolWaitError(new Error('whatever'), timeout, ['crew', 'app'])?.message).toBe(
    'OpenCode did not connect to the crew tools (crew, app) within 60 seconds',
  );
});

test('leaves a stopped run and other failures alone', () => {
  const stopped = new AbortController();
  stopped.abort();
  expect(toolWaitError(new Error('x'), stopped.signal, ['crew'])).toBeUndefined();
  const idle = new AbortController();
  expect(toolWaitError(new Error('boom'), idle.signal, ['crew'])).toBeUndefined();
});
