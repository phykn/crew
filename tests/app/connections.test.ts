import { expect, test, vi } from 'vitest';
import { fails, limited, openChat, reply } from '../support';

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
  expect(chat.connections.model('opencode', { model: 'sonnet', openModel: null })).toBe(model.id);
  // One given a model of its own runs on that, and on Claude still on its Claude model
  expect(chat.connections.model('opencode', { model: 'sonnet', openModel: 'ollama/other' })).toBe('ollama/other');
  expect(chat.connections.model('claude', { model: 'sonnet', openModel: 'ollama/other' })).toBe('sonnet');
  await expect(chat.connections.useOpenCode('ollama/missing')).resolves.toEqual(unavailable);
  expect(chat.connections.localModel()).toBe(model.id);
  expect(models.mock.calls).toEqual([[model.id], ['ollama/missing']]);
  chat.connections.saveOpenCodePath('/opt/opencode');
  expect(chat.connections.list().find((c) => c.id === 'opencode-local')?.path).toBe('/opt/opencode');
  chat.connections.saveOpenCodePath(null);
  expect(chat.connections.openCodePath()).toBeNull();
});

test('the connection in use is known to work or not from its checks and its runs, and says so only when that changes', async () => {
  const topics: string[] = [];
  const noLogin = fails('Not logged in', { error: 'authentication_failed' });
  const { chat, s } = openChat(
    { 리드: [reply('1'), reply('2'), noLogin, limited(), reply('3')] },
    { emit: (channel, e) => channel === 'changed' && topics.push((e as { topic: string }).topic) },
  );
  const now = () => {
    const { state, why } = chat.connections.list().find((c) => c.active)!;
    return [state, why?.code, topics.filter((t) => t === 'connections').length];
  };
  expect(now()).toEqual([null, undefined, 0]);
  await chat.send(s.id, 'a');
  await chat.send(s.id, 'b');
  expect(now()).toEqual(['ok', undefined, 1]);
  await chat.send(s.id, 'c');
  expect(now()).toEqual(['bad', 'account.noLogin', 2]);
  // A limit says nothing against the connection, nor for it
  await chat.send(s.id, 'd');
  expect(now()).toEqual(['bad', 'account.noLogin', 2]);
  await chat.send(s.id, 'e');
  expect(now()).toEqual(['ok', undefined, 3]);
  vi.spyOn(chat.agent, 'check').mockResolvedValue({ ok: false, error: { code: 'account.noAnswer' } });
  await chat.connections.check('claude-subscription');
  expect(now()).toEqual(['bad', 'account.noAnswer', 4]);
});

test('a check of a key replaced meanwhile says nothing of the new one', async () => {
  const { chat } = openChat();
  chat.connections.saveKey('claude-api', 'old');
  let answer: (got: { ok: false; error: { code: string } }) => void = () => {};
  vi.spyOn(chat.agent, 'check').mockReturnValue(new Promise((r) => (answer = r)));
  const checking = chat.connections.check('claude-api');
  chat.connections.saveKey('claude-api', 'new');
  answer({ ok: false, error: { code: 'account.badKey' } });
  await checking;
  expect(chat.connections.list().find((c) => c.id === 'claude-api')!.state).toBeNull();
});
