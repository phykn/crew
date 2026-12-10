import { expect, test, vi } from 'vitest';
import { NOT_HIRED, skipped } from '../../src/backend/domain/records';
import { openChat, reply } from '../support';

test('a model change starts a fresh Claude session that is handed the conversation', async () => {
  const { store, fake, chat, p, s } = openChat({ 통역: [reply('안녕하세요', 'claude-a'), reply('네', 'claude-b')] });
  await chat.send(s.id, '첫 질문');
  store.updateMember(store.readMember(p.id, 'interpreter').id, { model: 'opus' });
  await chat.send(s.id, '두 번째');
  expect(fake.calls.map((c) => c.options.resume)).toEqual([undefined, undefined]);
  expect(fake.calls[1].prompt).toContain('[Handoff]');
  expect(fake.calls[1].prompt).toContain('User: 첫 질문');
});

test('a member let go while queued does not run, and hiring again keeps them', async () => {
  const { store, fake, chat, p, s } = openChat();
  const researcher = store.readMember(p.id, 'researcher');
  chat.members.fire(researcher.id);
  expect(store.readMemberById(researcher.id).status).toBe('unhired');
  expect((await chat.runs.run(researcher, s.id, null, 'x')).error).toBe(NOT_HIRED);
  expect(fake.calls).toHaveLength(0);

  store.writeLeaving(researcher.id, true);
  chat.members.rehire(researcher.id);
  expect(store.readMemberById(researcher.id)).toMatchObject({ status: 'hired', leaving: false });
});

test('the busy feed says when the first run starts and the last one ends, so the computer stays awake in between', async () => {
  const busy: unknown[] = [];
  const { chat, s } = openChat(
    { 통역: [reply('네')] },
    { emit: (channel, payload) => channel === 'busy' && busy.push(payload) },
  );
  await chat.send(s.id, '안녕');
  expect(busy).toEqual([true, false]);
});

test('an OpenCode session gone from OpenCode is started afresh at once, handed what came before', async () => {
  const { store, chat, p, s } = openChat();
  vi.spyOn(chat.localAgent, 'models').mockResolvedValue({
    ok: true,
    models: [{ id: 'mock/m', provider: 'mock', name: 'M', vision: false }],
    binary: '/bin/opencode',
    plugins: [],
  });
  await chat.connections.useOpenCode('mock/m');
  const member = store.readMember(p.id, 'researcher');
  const agentSession = store.openAgentSession(s.id, member.id, 'opencode');
  store.writeAgentId(agentSession.id, 'opencode', 'ses_gone', 'mock/m');
  const starts: { resume?: string | null; prompt: string }[] = [];
  vi.spyOn(chat.localAgent, 'start').mockImplementation((input) => ({
    sessionRef: null,
    model: input.model,
    say: () => false,
    stop: async () => {},
    run: async (prompt) => {
      starts.push({ resume: input.resume, prompt });
      return input.resume
        ? { ...skipped('failed', 'gone'), lost: true }
        : { ...skipped('done'), sessionRef: 'ses_new', text: 'ok' };
    },
  }));
  const out = await chat.runs.run(member, s.id, null, 'Go.');
  expect(out.text).toBe('ok');
  expect(starts.map((start) => start.resume ?? null)).toEqual(['ses_gone', null]);
  expect(starts[1].prompt).toContain('[Handoff]');
  expect(store.openAgentSession(s.id, member.id, 'opencode')).toMatchObject({ sessionRef: 'ses_new', model: 'mock/m' });
});
