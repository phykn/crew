import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { launchApp, makeScratch, openProject } from './launch';

// The main process's fetch answers in place of Anthropic
const anthropicSays = (app: ElectronApplication, status: number) =>
  app.evaluate((_, status) => {
    globalThis.fetch = async () => new Response('{}', { status });
  }, status);

// Stands in for the user's OpenCode: says its version, serves two models, and notes each start in a file
function fakeOpenCode(dir: string) {
  const program = path.join(dir, 'bin', 'opencode');
  fs.mkdirSync(path.dirname(program));
  const starts = path.join(dir, 'starts');
  fs.writeFileSync(starts, '');
  fs.writeFileSync(
    program,
    `#!/usr/bin/env node
if (process.argv[2] === '--version') return console.log('1.18.33');
require('node:fs').appendFileSync(${JSON.stringify(starts)}, 'x');
const model = (id, name) => ({ id, name, status: 'active', capabilities: { toolcall: true, input: { text: true, image: false } } });
const answers = {
  '/config/providers': { providers: [{ id: 'openai', models: { a: model('a', 'Model A'), b: model('b', 'Model B') } }] },
  '/config': { plugin: [] },
  '/session': { id: 's' },
  '/session/s/message': { info: {}, parts: [{ type: 'text', text: 'PONG' }] },
};
const server = require('node:http').createServer((req, res) => res.end(JSON.stringify(answers[req.url.split('?')[0]] ?? {})));
server.listen(0, '127.0.0.1', () => console.log('opencode server listening on http://127.0.0.1:' + server.address().port));
`,
  );
  fs.chmodSync(program, 0o755);
  // Got ready before, which takes ten seconds and more
  fs.mkdirSync(path.join(dir, 'opencode'));
  fs.writeFileSync(path.join(dir, 'opencode', 'opencode-ready'), `${program}\n1.18.33`);
  return { program, starts: () => fs.readFileSync(starts, 'utf8').length };
}

test('the 연결 tab says what works: a key is taken up only once it answers, and one that fails says why', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, {});
  const page = await openProject(app, scratch.project);
  await page.getByRole('tab', { name: '연결' }).click();
  const sub = page.getByRole('region', { name: 'Claude 구독' });
  const api = page.getByRole('region', { name: 'Claude API' });
  // In use is not the same as working, which only a check or a run shows
  await expect(sub.getByText('사용 중')).toBeVisible();
  await expect(sub.getByText('연결됨')).toHaveCount(0);

  // The scripted crew answers as its own account, as the computer's login would
  await sub.getByRole('button', { name: '연결 확인' }).click();
  await expect(sub.getByText('연결됨')).toBeVisible();
  await expect(sub.getByRole('status')).toHaveText('Claude Code 로그인으로 연결했습니다 (script@crew.test).');

  // A key that does not work leaves the crew on what does
  await anthropicSays(app, 401);
  await api.getByLabel('Anthropic API 키').fill('sk-ant-e2e-wrong');
  await api.getByRole('button', { name: '키 저장하고 쓰기' }).click();
  await expect(api.getByText('연결 안 됨')).toBeVisible();
  await expect(api.getByRole('status')).toHaveText('키가 맞지 않습니다. 키를 다시 확인해 새로 저장해 주세요.');
  await expect(sub.getByText('사용 중')).toBeVisible();

  await anthropicSays(app, 200);
  // The box for a new one stays open
  await api.getByLabel('Anthropic API 키').fill('sk-ant-e2e');
  await api.getByRole('button', { name: '키 저장하고 쓰기' }).click();
  await expect(api.getByText('사용 중')).toBeVisible();
  await expect(api.getByText('연결됨')).toBeVisible();
  await expect(api.getByRole('status')).toHaveText('키가 맞습니다.');
  await expect(sub.getByText('사용 중')).toHaveCount(0);

  await expect(api.getByRole('button', { name: '새 키로 바꾸기' })).toBeVisible();

  // Removing the key in use puts the crew back on the subscription
  await api.getByRole('button', { name: '키 지우기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '지우기' }).click();
  await expect(sub.getByText('사용 중')).toBeVisible();
  await expect(api.getByRole('button', { name: '키 지우기' })).toHaveCount(0);
  await app.close();
});

test('OpenCode starts only when its models are asked for, and nothing on the tab moves meanwhile', async () => {
  test.skip(process.platform === 'win32', 'a stand-in program must be an .exe there');
  const scratch = makeScratch();
  const fake = fakeOpenCode(path.dirname(scratch.db));
  const app = await launchApp(scratch.db, {});
  const page = await openProject(app, scratch.project);
  const tab = (name: string) => page.getByRole('tab', { name }).click();
  await page.evaluate(
    (path) => (window as never as Window).crew.call('connections.saveOpenCodePath', { path }),
    fake.program,
  );
  await tab('연결');
  const open = page.getByRole('region', { name: 'OpenCode' });
  await expect(open.getByRole('status')).toContainText('처음 한 번은 몇 분');
  await tab('대화');
  await tab('연결');
  expect(fake.starts()).toBe(0);

  const height = async () => (await open.boundingBox())!.height;
  const before = await height();
  const heights = page.evaluate(async () => {
    const card = document.querySelector('.connection[aria-label="OpenCode"]')!;
    const seen = new Set<number>();
    while (!card.querySelector('.connection-act:not(:disabled) [role="combobox"]')) {
      seen.add(card.getBoundingClientRect().height);
      await new Promise(requestAnimationFrame);
    }
    return [...seen, card.getBoundingClientRect().height];
  });
  await open.getByRole('button', { name: '쓸 수 있는 모델 보기' }).click();
  expect(new Set([before, ...(await heights)]).size).toBe(1);
  expect(fake.starts()).toBe(1);

  await open.getByRole('combobox', { name: 'OpenCode 모델' }).click();
  await page.getByRole('option', { name: /Model B/ }).click();
  await open.getByRole('button', { name: '이걸로 쓰기' }).click();
  await expect(open.getByText('사용 중')).toBeVisible();
  await expect(open.getByRole('status')).toHaveText('Model B 모델을 쓰고 있습니다.');
  await expect(open.getByText('연결됨')).toHaveCount(0);
  await open.getByRole('button', { name: '연결 확인' }).click();
  await expect(open.getByText('연결됨')).toBeVisible();

  // Any member may run on another of its models, picked where the member is, and the crew's list says so
  await open.page().getByRole('button', { name: '크루 열기' }).click();
  await page.getByLabel('코드 검토 설정').click();
  const model = page.getByRole('combobox', { name: '코드 검토 모델' });
  await expect(model).toHaveText('연결에서 고른 모델');
  await model.click();
  await page.getByRole('option', { name: /Model A/ }).click();
  await expect(model).toHaveText(/Model A/);
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  await expect(page.getByLabel('코드 검토 설정')).toHaveText('코드 검토루이a');
  await expect(page.getByLabel('코드 작성 설정')).toHaveText('코드 작성지안b');
  await tab('연결');

  // The list read once is there at once on the way back
  const starts = fake.starts();
  await tab('대화');
  await tab('연결');
  await expect(open.getByRole('combobox', { name: 'OpenCode 모델' })).toHaveText(/Model B/);
  expect(fake.starts()).toBe(starts);

  // A program that is gone says so, with the place to name another open under it
  await open.getByRole('button', { name: 'OpenCode 위치 직접 지정' }).click();
  await open.getByLabel('OpenCode 위치 직접 지정').fill('/nonexistent/opencode');
  await open.getByRole('button', { name: '저장' }).click();
  await expect(open.getByText('연결 안 됨')).toBeVisible();
  await expect(open.getByRole('status')).toContainText('OpenCode를 찾을 수 없습니다');
  await app.close();
});
