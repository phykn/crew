import { expect, test } from 'vitest';
import { runConfig, toolWaitError } from '../../../src/backend/adapters/opencode/agent';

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

test('hands the model only the crew servers, and denies every other tool', () => {
  const config = runConfig(
    { cwd: '/p', model: 'a/b', system: 'S', canUseTool: async () => ({ behavior: 'deny', message: '' }) },
    {
      crew_project: {},
      'my.notes': {},
    },
  );
  const tools = { '*': false, 'crew_project_*': true, 'my_notes_*': true };
  const permission = { '*': 'deny', 'crew_project_*': 'allow', 'my_notes_*': 'allow' };
  expect(config).toMatchObject({ tools, permission, default_agent: 'crew', agent: { crew: { tools, permission } } });
  expect(config.agent.crew.prompt).toContain('Project folder: /p');
});
