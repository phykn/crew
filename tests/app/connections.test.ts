import { expect, test, vi } from 'vitest';
import { openChat } from '../support';

test('the crew runs on the subscription with no key until the API, once its key is saved, is put in use', () => {
  const topics: unknown[] = [];
  const { chat } = openChat({}, { emit: (_ch, e) => topics.push(e) });
  const active = () => chat.connections.list().find((c) => c.active)!.id;
  expect(active()).toBe('claude-subscription');
  expect(chat.connections.key()).toBeNull();
  expect(() => chat.connections.use('claude-api')).toThrow('save the API key first');
  expect(() => chat.connections.saveKey('claude-subscription', 'x')).toThrow();

  chat.connections.saveKey('claude-api', 'sk-ant-test');
  // Saved but not in use: the subscription still runs without it
  expect(chat.connections.key()).toBeNull();
  chat.connections.use('claude-api');
  expect(active()).toBe('claude-api');
  expect(chat.connections.key()).toBe('sk-ant-test');

  // The key going takes the API out of use, back to the subscription
  chat.connections.removeKey('claude-api');
  expect(active()).toBe('claude-subscription');
  expect(chat.connections.key()).toBeNull();
  expect(topics.filter((t) => (t as { topic: string }).topic === 'connections')).toHaveLength(3);
});

test("the API's check without a saved key says so instead of asking anyone", async () => {
  const { chat } = openChat();
  expect(await chat.connections.check('claude-api')).toEqual({ ok: false, error: { code: 'account.noKey' } });
});

test('selects an explicit OpenCode model and keeps the current one when another is unavailable', async () => {
  const { chat } = openChat();
  const model = { id: 'opencode/vision', provider: 'opencode', name: 'Vision', vision: true };
  const unavailable = { ok: false, error: { code: 'connect.opencodeUnavailable', model: 'ollama/missing' } } as const;
  const models = vi
    .spyOn(chat.localAgent, 'models')
    .mockResolvedValueOnce({ ok: true, models: [model], binary: '/bin/opencode', plugins: [] })
    .mockResolvedValueOnce(unavailable);
  await expect(chat.connections.useOpenCode(model.id)).resolves.toEqual({ ok: true });
  expect(chat.connections.engine()).toBe('opencode');
  expect(chat.connections.model('opencode', 'sonnet')).toBe(model.id);
  await expect(chat.connections.useOpenCode('ollama/missing')).resolves.toEqual(unavailable);
  expect(chat.connections.localModel()).toBe(model.id);
  expect(models.mock.calls).toEqual([[model.id], ['ollama/missing']]);
  chat.connections.saveOpenCodePath('/opt/opencode');
  expect(chat.connections.list().find((c) => c.id === 'opencode-local')?.path).toBe('/opt/opencode');
  chat.connections.saveOpenCodePath(null);
  expect(chat.connections.openCodePath()).toBeNull();
});
