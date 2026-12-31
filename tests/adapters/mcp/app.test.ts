import { expect, test, vi } from 'vitest';
import fs from 'node:fs';
import { OFF_CATALOG, appActions, appServer } from '../../../src/backend/adapters/mcp/app';
import { checkCall } from '../../../src/backend/domain/policy';
import { say } from '../../../src/frontend/locale';
import { never, openChat, reply, toolText, type Turn } from '../../support';

test('리드 finds the stopped test task the user picks, opens its log, resumes only that one, and renames a member, all without another run', async () => {
  const navigated: unknown[] = [];
  const tool = (name: string, a: Record<string, unknown>) => toolText(fake, name, a);
  // The scripted model acts on what the tools answer, as a real one would
  const finds: Turn = async (p, o) => {
    const [t] = JSON.parse(
      await tool('app_read', { action: 'tasks.find', args: { query: '시험', status: 'stopped' } }),
    );
    await tool('app_act', { action: 'open.log', args: { task_id: t.id } });
    return reply(`업무 #${t.id}: ${JSON.stringify(t.stopReasons)}`, 's')(p, o);
  };
  const resumes: Turn = async (p, o) => {
    const done = await tool('app_act', { action: 'tasks.resume', args: { task_id: stopped[1].id } });
    const named = await tool('app_act', { action: 'crew.update', args: { role: '시험', nickname: '새별' } });
    return reply(`${done} ${named}`, 's')(p, o);
  };
  const { store, fake, chat, p, s, project } = openChat(
    { 리드: [finds, resumes], 시험: [never] },
    { emit: (ch, payload) => ch === 'navigate' && navigated.push(payload) },
  );
  const research = chat.workflows.shipped.find((w) => w.kind === 'research')!;
  const stopped = ['시험 A', '시험 B'].map((title, i) => {
    const t = store.createTask({
      sessionId: s.id,
      kind: 'research',
      title,
      request: '테스트',
      workflow: { ...research, steps: research.steps.map((x) => ({ ...x, role: 'tester' })) },
    });
    store.writeTaskStatus(t.id, 'stopped', '', {
      code: 'task.fail',
      title,
      why: { code: 'retries', step: `사유 ${i + 1}`, n: 3 },
    });
    return t;
  });

  const asking = chat.send(s.id, '지난번 테스트가 왜 멈췄는지 보여줘');
  await vi.waitFor(() => expect(store.listMessages(s.id).at(-1)!.question?.options).toHaveLength(2));
  chat.questions.answer(store.listMessages(s.id).at(-1)!.question!.id, `#${stopped[1].id} 시험 B (stopped)`);
  await asking;
  expect(store.listMessages(s.id).at(-1)!.text).toContain('사유 2');
  expect(navigated).toEqual([{ sessionId: s.id, view: 'log', taskId: stopped[1].id }]);
  expect(stopped.map((t) => store.readTask(t.id).status)).toEqual(['stopped', 'stopped']);

  await chat.send(s.id, '그거 이어서 하고, 시험 별명은 새별로 바꿔줘');
  expect(stopped.map((t) => store.readTask(t.id).status)).toEqual(['stopped', 'running']);
  expect(store.readMember(p.id, 'tester').nickname).toBe('새별');
  // The only other run is the resumed task's own step
  await vi.waitFor(() => expect(fake.calls.map((c) => c.role)).toEqual(['리드', '리드', '시험']));

  // Another project's task is not there for this session, and nothing opens
  const other = store.createSession(store.addProject(`${project}-other`).id);
  appServer(fake.sdk, chat, other.id);
  expect(await tool('app_act', { action: 'open.log', args: { task_id: stopped[0].id } })).toContain('has no task');
  expect(navigated).toHaveLength(1);
  expect(await tool('app_act', { action: 'open.workflow', args: { kind: 'nope' } })).toContain('no workflow nope');
  // A read goes through app_read only, so a read-only grant cannot be used to act
  expect(await tool('app_act', { action: 'help', args: {} })).toContain('app_read');

  // With read access only, resuming is not 리드's to do
  const secretary = store.readMember(p.id, 'interpreter');
  chat.members.setPermissions(secretary.id, { mcp: [{ server: 'app', access: 'read' }] });
  const policy = chat.runs.policy(store.readMemberById(secretary.id), p, `session-${s.id}`);
  expect(checkCall(policy, 'mcp__app__app_act', { action: 'tasks.resume' }).kind).not.toBe('allow');
  expect(checkCall(policy, 'mcp__app__app_read', { action: 'tasks.find' }).kind).toBe('allow');
});

test('a temp whose work is done leaves without a card, and a regular leaves or comes back only once allowed', async () => {
  const { store, fake, chat, p, s } = openChat();
  appServer(fake.sdk, chat, s.id);
  const temp = store.addMember(p.id, {
    key: 'researcher-1-research',
    nickname: '이안2',
    model: 'haiku',
    openModel: null,
    temp: true,
  });
  const hire = (role: string, hired: boolean) =>
    toolText(fake, 'app_act', { action: 'crew.hire', args: { role, hired } });
  const card = () => store.listMessages(s.id).at(-1)?.question;

  expect(await hire('researcher-1-research', false)).toContain('let go');
  expect(store.readMemberById(temp.id).status).toBe('unhired');
  expect(card()).toBeUndefined();

  // 리드 cannot be let go, so that is refused without asking
  expect(await hire('리드', false)).toContain('cannot be let go');
  expect(card()).toBeUndefined();

  // 시험 ends in a consonant, so the card shows whether its particle follows the role and not the bracket
  const tester = store.readMember(p.id, 'tester');
  for (const hired of [false, true]) {
    const asked = hire('시험', hired);
    await vi.waitFor(() => expect(card()?.answer).toBeNull());
    expect(say(card()!.say!)).toContain(hired ? '시험(시안)을 다시 고용할까요' : '시험(시안)을 내보낼까요');
    chat.questions.answer(card()!.id, 'allow');
    await asked;
    expect(store.readMemberById(tester.id).status).toBe(hired ? 'hired' : 'unhired');
  }
});

test("the app's catalog covers every call the window makes, or says why not", () => {
  const { chat, s } = openChat();
  const covered = appActions(chat, s.id).flatMap((a) => a.ui);
  const ipc = fs.readFileSync('src/backend/adapters/electron/ipc.ts', 'utf-8');
  const window = [...ipc.matchAll(/'([a-z]+\.[a-zA-Z]+)': handle\(/g)].map((m) => m[1]);
  expect(window.length).toBeGreaterThan(30);
  expect(window.filter((c) => !covered.includes(c) && !(c in OFF_CATALOG))).toEqual([]);
  expect(Object.keys(OFF_CATALOG).filter((c) => covered.includes(c) || !window.includes(c))).toEqual([]);
});

test('changing the approval mode waits for the user, and a refusal leaves it as it was', async () => {
  const { store, fake, chat, p, s } = openChat();
  appServer(fake.sdk, chat, s.id);
  const act = (mode: string) => toolText(fake, 'app_act', { action: 'mode.set', args: { mode } });
  const card = () => store.listMessages(s.id).at(-1)!.question!;

  const refused = act('bypass');
  await vi.waitFor(() => expect(say(card().say!)).toContain('검사 안 함으로'));
  // Allowing is the last option, the card's main button, as on every card
  expect(card().options).toEqual(['refuse', 'allow']);
  chat.questions.answer(card().id, 'refuse');
  expect(await refused).toContain('refused');
  expect(store.readProject(p.id).mode).toBe('manual');

  const allowed = act('auto');
  await vi.waitFor(() => expect(card().answer).toBeNull());
  chat.questions.answer(card().id, 'allow');
  expect(await allowed).toContain('now auto');
  expect(store.readProject(p.id).mode).toBe('auto');
});

test('deleting a session or document that cannot go is refused before any card', async () => {
  const { store, fake, chat, s, project } = openChat();
  const other = chat.createSession(store.addProject(`${project}-other`).id);
  appServer(fake.sdk, chat, s.id);
  const act = (action: string, args: Record<string, unknown>) => toolText(fake, 'app_act', { action, args });
  expect(await act('sessions.delete', { session_id: other.id })).toContain('has no session');
  expect(await act('sessions.delete', { session_id: s.id })).toContain('cannot be deleted');
  expect(store.listMessages(s.id).filter((m) => m.question)).toEqual([]);
});

test('a saved workflow is deleted only once the user allows it, and a sample never', async () => {
  const { store, fake, chat, p, s } = openChat();
  appServer(fake.sdk, chat, s.id);
  const { steps } = chat.workflows.current(p.id, 'research').rules;
  chat.workflows.create({ projectId: p.id, label: '내 조사', from: { steps }, by: { name: 'test' } });
  const remove = (kind: string) => toolText(fake, 'app_act', { action: 'workflows.remove', args: { kind } });
  expect(await remove('code')).toContain('cannot be deleted');
  const allowed = remove('내 조사');
  await vi.waitFor(() => expect(say(store.listMessages(s.id).at(-1)!.question!.say!)).toContain('내 조사'));
  chat.questions.answer(store.listMessages(s.id).at(-1)!.question!.id, 'allow');
  expect(await allowed).toContain('Deleted');
  expect(chat.workflows.list(p.id).every((w) => w.sample)).toBe(true);
});
