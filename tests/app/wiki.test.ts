import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { checkCall } from '../../src/backend/domain/policy';
import { openChat, reply } from '../support';

test('a run starts with its own memory and this project wiki only, sent again only once they change', async () => {
  const { store, fake, chat, p: a } = openChat({ 시험: [reply('ok'), reply('ok'), reply('ok')] });
  const other = path.join(path.dirname(a.path), 'other');
  fs.mkdirSync(other);
  const b = store.addProject(other);
  chat.members.seed(b.id);
  const tester = store.readMember(a.id, 'tester');
  const user = { name: '사용자' };
  chat.wiki.write(a.id, '테스트 방법', 'npm test', user);
  chat.wiki.write(b.id, '다른 프로젝트 문서', 'x', user);
  chat.wiki.remember(a.id, tester.id, '- node --test를 쓴다');
  chat.wiki.remember(a.id, store.readMember(a.id, 'coder').id, '- 코드 작성의 기억');

  const session = store.createSession(a.id).id;
  await chat.runs.run(tester, session, null, 'hi');
  // The roster stays in the system prompt; memory and the wiki index, which change often, ride in the prompt
  const prompt = fake.calls[0].prompt;
  expect(String(fake.calls[0].options.systemPrompt)).toContain('- coder (코드 작성):');
  expect(prompt).toContain('- 테스트 방법: npm test');
  expect(prompt).toContain('node --test를 쓴다');
  expect(prompt).not.toContain('다른 프로젝트 문서');
  expect(prompt).not.toContain('코드 작성의 기억');
  await chat.runs.run(tester, session, null, 'again');
  chat.wiki.write(a.id, '배포', 'npm run make', user);
  await chat.runs.run(tester, session, null, 'later');
  expect(fake.calls.slice(1).map((c) => c.prompt.includes('# Project wiki index'))).toEqual([false, true]);
});

test('the wiki graph draws each [[link]] once and shows a linked title with no document as one to write', () => {
  const { chat, p } = openChat();
  const user = { name: '사용자' };
  chat.wiki.write(p.id, '테스트 방법', '[[계산 모듈]]을 [[계산 모듈]]처럼 돌립니다. [[CLI]]도 봅니다.', user);
  chat.wiki.write(p.id, '계산 모듈', 'calc.py의 함수들', user);
  expect(chat.wiki.graph(p.id)).toEqual({
    nodes: [
      { title: '계산 모듈', missing: false },
      { title: '테스트 방법', missing: false },
      { title: 'CLI', missing: true },
    ],
    edges: [
      { from: '테스트 방법', to: '계산 모듈' },
      { from: '테스트 방법', to: 'CLI' },
    ],
  });
});

test("a document written again after its deletion keeps the old one's history on the timeline", () => {
  const { chat, p } = openChat();
  const user = { name: '사용자' };
  chat.wiki.write(p.id, 'A', '1', user);
  chat.wiki.write(p.id, 'A', '2', user);
  chat.wiki.remove(p.id, 'A', user);
  chat.wiki.write(p.id, 'A', '3', user);
  expect(chat.wiki.timeline(p.id).map((c) => c.kind)).toEqual(['create', 'delete', 'edit', 'create']);
  expect(chat.wiki.find(p.id, 'A')!.body).toBe('3\n');
  expect(fs.readFileSync(path.join(p.path, '.crew', 'wiki', 'index.md'), 'utf8')).toBe('# Index\n\n- [[A]]: 3\n');
});

test("each agent's memory is one file under the project's .crew/memory, a copy shares it, and no agent writes it directly", () => {
  const { store, chat, p } = openChat();
  const coder = store.readMember(p.id, 'coder');
  chat.wiki.remember(p.id, coder.id, '- 테스트는 pytest\n- 답은 짧게\n');
  const file = path.join(p.path, '.crew', 'memory', 'coder.md');
  expect(fs.readFileSync(file, 'utf8')).toBe('- 테스트는 pytest\n- 답은 짧게\n');

  // A rewrite replaces the whole memory, so a line that no longer holds is gone
  chat.wiki.remember(p.id, coder.id, '- 테스트는 npm test');
  expect(chat.wiki.memories(p.id)).toEqual([{ key: 'coder', text: '- 테스트는 npm test' }]);

  const copy = { ...coder, key: 'coder-1-develop' };
  expect(chat.wiki.memoryFile(p.id, copy.key)).toBe(file);
  expect(checkCall(chat.runs.policy(coder, p, 'x'), 'Write', { file_path: file }).kind).toBe('deny');
});

test('a project gets its .crew/memory and .crew/wiki folders as soon as it is added', () => {
  const { chat, p } = openChat();
  const dir = path.join(path.dirname(p.path), 'fresh');
  fs.mkdirSync(dir);
  chat.addProject(dir);
  expect(['memory', 'wiki'].map((f) => fs.statSync(path.join(dir, '.crew', f)).isDirectory())).toEqual([true, true]);
});

test("a title never names the app's own files, a Windows device, or the same file as another", () => {
  const { chat, p } = openChat();
  const user = { name: '사용자' };
  for (const title of ['Index', 'LOG', 'con', 'COM1']) expect(() => chat.wiki.write(p.id, title, 'x', user)).toThrow();
  chat.wiki.write(p.id, 'Plan.\r\n', 'first', user);
  expect(chat.wiki.find(p.id, 'Plan')?.body).toBe('first\n');
  expect(chat.wiki.list(p.id).map((d) => d.title)).toEqual(['Plan']);
});

test('a document and a member’s notes are found by title and member, and never outside the project’s .crew folder', () => {
  const { chat, store, p } = openChat();
  const user = { name: 'user' };
  chat.wiki.write(p.id, '배포', 'npm run make', user);
  const coder = store.readMember(p.id, 'coder').id;
  chat.wiki.remember(p.id, coder, '- 검사는 한곳에');
  const root = fs.realpathSync.native(path.join(p.path, '.crew'));
  expect(chat.wiki.docFile(p.id, '배포')).toBe(path.join(root, 'wiki', '배포.md'));
  expect(chat.wiki.notesFile(p.id, coder)).toBe(path.join(root, 'memory', 'coder.md'));

  const outside = path.join(path.dirname(p.path), 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.md'), 'x');
  fs.writeFileSync(path.join(outside, 'reviewer.md'), 'x');
  fs.symlinkSync(path.join(outside, 'secret.md'), path.join(root, 'wiki', '링크.md'));
  for (const title of ['없는 문서', '링크', '../../outside/secret', '..'])
    expect(() => chat.wiki.docFile(p.id, title), title).toThrow();
  // The whole folder may be a link as well
  fs.rmSync(path.join(root, 'memory'), { recursive: true });
  fs.symlinkSync(outside, path.join(root, 'memory'), 'junction');
  expect(() => chat.wiki.notesFile(p.id, store.readMember(p.id, 'reviewer').id)).toThrow();
});
