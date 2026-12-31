import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { seed } from '../bench/seed';
import { Store } from '../src/backend/adapters/sqlite/store';
import { CHANGE, launchApp, makeScratch, openProject, openReport, openTask, taskRow } from './launch';

const hb = (summary: string, more: Record<string, unknown> = {}) => ({
  structured: { summary, body: '', points: [], files: [], checks: [], ...more },
});
const pass = hb('통과', { verdict: 'pass', checks: ['ok'] });
const start = (title: string, how: object = { steps: CHANGE }) => ({
  call: { name: 'start_task', input: { original: '원문', title, request: 'r', ...how } },
  text: '시작했습니다.',
});
const FIND = process.platform === 'darwin' ? 'Meta+f' : 'Control+f';
// One small change to one file, passed by everyone
const SMALL = {
  리드: [start('검색 개선'), { text: '검색을 고쳤습니다.' }],
  '코드 작성': [
    {
      tool: { name: 'Write', input: { file_path: 'search.js' } },
      write: { file: 'search.js', text: 'v1\n' },
      ...hb('수정'),
    },
  ],
  '코드 검토': [pass],
  시험: [pass],
};

async function say(page: Page, text: string) {
  await page.getByLabel('메시지').fill(text);
  await page.getByLabel('메시지').press('Enter');
}

async function another(page: Page, session: string) {
  await page.getByLabel('대화 고르기').click();
  await page.getByRole('option', { name: session, exact: true }).click();
}

// What the main process would say as a member picks up a tool, which the scripted crew does not
async function acts(app: ElectronApplication, page: Page, who: string, taskId: number | null, act: object) {
  const ev = await page.evaluate(async (who) => {
    const { projectId, sessionId } = (await window.crew.call('last.read')) as { projectId: number; sessionId: number };
    const members = (await window.crew.call('members.list', { projectId })) as { id: number; key: string }[];
    return { sessionId, memberId: members.find((m) => m.key === who)!.id };
  }, who);
  await app.evaluate(({ BrowserWindow }, ev) => BrowserWindow.getAllWindows()[0].webContents.send('activity', ev), {
    ...ev,
    taskId,
    act,
  });
}

test('a task’s window shows the way through, who is at work and what they do, or why it ended', async () => {
  const scratch = makeScratch({ 'search.js': 'v0\n' });
  const app = await launchApp(scratch.db, {
    리드: [
      start('검색 개선', { kind: 'code' }),
      start('자료 조사', { kind: 'research' }),
      { text: '조사가 실패했습니다.' },
    ],
    계획: [hb('계획')],
    '코드 검토': [hb('계획 통과', { verdict: 'pass' })],
    '코드 작성': [{ tool: { name: 'WebFetch', input: { url: 'https://example.com' } }, wait: 60_000, ...hb('수정') }],
    조사: [{ structured: { nothing: 1 } }, { structured: { nothing: 1 } }, { structured: { nothing: 1 } }],
  });
  const page = await openProject(app, scratch.project);
  await say(page, '검색 고쳐줘');
  const card = await openTask(page, '검색 개선');
  await expect(card).toContainText('내 답변 대기');
  // The card waits here too, so it can be answered without going back
  await page.getByRole('button', { name: '허용', exact: true }).click();

  const steps = card.getByLabel('진행 단계').getByRole('listitem');
  await expect(steps).toHaveText([
    '계획: 완료',
    '계획 검토: 완료',
    '코드 작성: 진행 중',
    '코드 검토: 남음',
    '시험: 남음',
  ]);
  const worker = card.locator('.task-worker');
  await expect(worker).toContainText('지안');
  await expect(worker.locator('.task-clock')).toHaveText(/^\d+초$/);
  const at = await worker.locator('.task-clock').textContent();
  await expect(worker.locator('.task-clock')).not.toHaveText(at!);
  await acts(app, page, 'coder', 1, { kind: 'edit', what: 'search.js' });
  await expect(worker).toContainText('search.js 고치는 중');
  // A command may hold a secret, so its text never shows
  await acts(app, page, 'coder', 1, { kind: 'shell', what: 'TOKEN=abc npm test' });
  await expect(worker).toContainText('명령 실행하는 중');
  await expect(card).not.toContainText('TOKEN');

  await page.getByRole('tab', { name: '리드와 대화' }).click();
  await say(page, '조사도 해줘');
  // The list says who is at each, and what failed waits on the user
  await expect(page.getByRole('region', { name: '작업 중' })).toContainText('지안');
  await expect(page.getByRole('region', { name: '나를 기다림' })).toContainText('자료 조사', { timeout: 20_000 });
  const failed = await openTask(page, '자료 조사');
  await expect(failed.locator('.task-why')).not.toBeEmpty();
  await expect(failed.getByRole('button', { name: '재개' })).toBeVisible();
  // Put away, it is with what is over
  await failed.getByRole('button', { name: '끝남으로 옮기기' }).click();
  await expect(page.getByRole('region', { name: '끝남' })).toContainText('자료 조사');
  await app.close();
});

test('while 리드 has said nothing yet, the waiting bubble says what it is doing', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, { 리드: [{ text: '', wait: 60_000 }] });
  const page = await openProject(app, scratch.project);
  await say(page, '무슨 프로젝트야?');
  const pending = page.locator('.message[data-pending]');
  await expect(pending).toHaveText('생각하는 중');
  await acts(app, page, 'interpreter', null, { kind: 'read', what: 'package.json' });
  await expect(pending).toHaveText('package.json 읽는 중');
  // What the librarian does on its own is not 리드's
  await acts(app, page, 'librarian', null, { kind: 'wiki', what: '배포' });
  await expect(pending).toHaveText('package.json 읽는 중');
  await app.close();
});

test('nothing blinks as if at work while 리드’s own card waits for the user', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, {
    리드: [{ text: '', tool: { name: 'WebFetch', input: { url: 'https://example.com' } }, wait: 60_000 }],
  });
  const page = await openProject(app, scratch.project);
  await say(page, '문서 찾아줘');
  const allow = page.getByRole('button', { name: '허용', exact: true });
  await expect(allow).toBeVisible();
  await expect(page.locator('.message[data-pending]')).toHaveCount(0);
  // The address is code in a box of its own, whole
  await expect(page.locator('.answer-what')).toHaveText('https://example.com');
  await allow.click();
  await expect(page.locator('.message[data-pending]')).toHaveText('생각하는 중');
  await app.close();
});

test('an answer that failed says so apart from an answer, and asking again answers it without saying it twice', async () => {
  const scratch = makeScratch();
  // A script with no line left for 리드 fails its run
  const app = await launchApp(scratch.db, { 리드: [] });
  const page = await openProject(app, scratch.project);
  await say(page, '안녕');
  const failure = page.locator('.message.secretary').filter({ hasText: '답하는 중 오류가 났습니다' });
  await expect(failure).toHaveCount(1);
  await expect(failure.locator('.bubble')).toHaveCount(0);
  await failure.getByRole('button', { name: '다시 시도' }).click();
  await expect(failure).toHaveCount(2);
  await expect(page.getByLabel('나')).toHaveCount(1);
  // Only the last one still has something to do
  await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(1);
  await app.close();
});

// Writes to the record of a running app from outside, and has the window read it again
async function tell(app: ElectronApplication, db: string, sessionId: number, write: (live: Store) => void) {
  const live = new Store(db);
  write(live);
  live.db.close();
  await app.evaluate(({ BrowserWindow }, sessionId) => {
    for (const topic of ['messages', 'tasks'])
      BrowserWindow.getAllWindows()[0].webContents.send('changed', { topic, sessionId });
  }, sessionId);
}

test('what a restart cut offers to be asked again only when an answer is missing, and a report that was ready then comes', async () => {
  const scratch = makeScratch();
  seed(scratch.db, scratch.project, { tasks: 1, others: 0 });
  const store = new Store(scratch.db);
  const { sessionId } = JSON.parse(store.readSetting('last')!) as { sessionId: number };
  const [done] = store.listTasks(sessionId);
  const cut = (answer: boolean) => ({ code: 'chat.restarted', titles: ['배포 정리'], answer });
  store.addMessage(sessionId, 'secretary', '', null, [], null, cut(false));
  store.db.close();
  const app = await launchApp(scratch.db, { 리드: [{ text: '업무 결과를 전합니다' }] });
  const page = await app.firstWindow();
  const line = page.locator('.message').filter({ hasText: '배포 정리 업무가 멈췄습니다' });
  const again = page.getByRole('button', { name: '다시 시도' });
  await expect(line).toHaveCount(1);
  await expect(line.locator('.bubble')).toHaveCount(0);
  await expect(again).toHaveCount(0);
  await tell(app, scratch.db, sessionId, (live) =>
    live.addMessage(sessionId, 'secretary', '', null, [], null, cut(true)),
  );
  await expect(again).toHaveCount(1);
  await tell(app, scratch.db, sessionId, (live) =>
    live.addMessage(sessionId, 'secretary', '', null, [], done.id, { code: 'chat.untold', title: done.title }),
  );
  await expect(page.locator('.message').last()).toContainText('결과를 전하지 못했습니다');
  await again.click();
  await expect(page.locator('.message').last()).toContainText('업무 결과를 전합니다');
  await expect(
    page
      .locator('.message')
      .last()
      .getByRole('button', { name: /^업무 열기/ }),
  ).toBeVisible();
  await expect(again).toHaveCount(0);
  await app.close();
});

test('a missing login opens Connect from its message, a usage limit waits rather than fails, and a card takes free words', async () => {
  const scratch = makeScratch();
  seed(scratch.db, scratch.project, { tasks: 1, others: 0 });
  const store = new Store(scratch.db);
  const { sessionId } = JSON.parse(store.readSetting('last')!) as { sessionId: number };
  const [done] = store.listTasks(sessionId);
  const task = store.createTask({ ...done, title: '배포 정리' });
  const until = new Date().setHours(23, 59, 0, 0);
  store.writeTaskStatus(task.id, 'stopped', '', { code: 'task.limit', title: task.title, until });
  store.addMessage(sessionId, 'user', '안녕');
  store.addMessage(sessionId, 'secretary', '', null, [], null, { code: 'chat.noLogin' });
  store.db.close();
  const app = await launchApp(scratch.db);
  const page = await app.firstWindow();
  const pill = taskRow(page, '배포 정리').locator('.task-pill');
  await expect(pill).toHaveText('23:59까지 한도 대기');
  await expect(pill).toHaveAttribute('data-tone', 'wait');
  await page.getByRole('button', { name: '연결 열기' }).click();
  await expect(page.getByRole('tab', { name: '연결' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '대화' }).click();
  // A task the login stopped waits too, and its card opens Connect as well
  const blocked = await openTask(page, '배포 정리');
  await tell(app, scratch.db, sessionId, (live) =>
    live.writeTaskStatus(task.id, 'stopped', '', {
      code: 'task.blocked',
      title: task.title,
      why: { code: 'chat.noLogin' },
    }),
  );
  await expect(pill).toHaveAttribute('data-tone', 'wait');
  await expect(blocked.locator('.task-why')).toContainText('Claude 로그인이 없거나');
  await page.screenshot({ path: 'test-results/ways-out.png' });
  await blocked.getByRole('button', { name: '연결 열기' }).click();
  await expect(page.getByRole('tab', { name: '연결' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '리드와 대화' }).click();

  // Cards are closed as the app starts, so this one comes while it runs
  await tell(app, scratch.db, sessionId, (live) => {
    const say = { code: 'card.decision', role: 'conductor', nickname: '세라', question: '어디에 둘까요?' };
    const card = { sessionId, taskId: null, kind: 'choice', say, options: ['화면', '서버'] } as const;
    live.addMessage(
      sessionId,
      'secretary',
      '',
      live.addQuestion({ ...card, options: [...card.options], payload: { free: true } }),
    );
  });
  const field = page.getByLabel('직접 써서 답하기');
  await field.fill('서버');
  await field.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '✓ 서버' })).toBeVisible();
  await expect(field).toHaveCount(0);
  await app.close();
});

test('a report says its task was undone, after a look at another session too, and the task’s window takes the undo back', async () => {
  const scratch = makeScratch({ 'search.js': 'v0\n' });
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=u', '-c', 'user.email=u@x', ...args], { cwd: scratch.project });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'start');
  const file = path.join(scratch.project, 'search.js');
  const app = await launchApp(scratch.db, SMALL);
  const page = await openProject(app, scratch.project);
  await say(page, '검색 고쳐줘');
  const report = await openReport(page);
  await report.getByRole('button', { name: '되돌리기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '되돌리기' }).click();
  await expect(report).toContainText('되돌림');
  expect(fs.readFileSync(file, 'utf8')).toBe('v0\n');

  await page.getByRole('tab', { name: '리드와 대화' }).click();
  const told = page.locator('.message').last();
  await expect(told).toContainText('되돌림');
  await page.getByRole('button', { name: '새 대화' }).click();
  await expect(told).toHaveCount(0);
  await another(page, '검색 고쳐줘');
  await expect(told).toContainText('되돌림');
  await openReport(page);
  await expect(report).toContainText('되돌림');
  await expect(report.getByRole('button', { name: '되돌리기' })).toHaveCount(0);
  await report.getByRole('button', { name: '되살리기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '되살리기' }).click();
  await expect(report.getByRole('button', { name: '되돌리기' })).toBeVisible();
  await expect(report).not.toContainText('되돌림');
  expect(fs.readFileSync(file, 'utf8')).toBe('v1\n');
  await app.close();
});

test('a folder without git still names the files a task changed, and says why they do not open', async () => {
  const scratch = makeScratch({ 'search.js': 'v0\n' });
  const app = await launchApp(scratch.db, SMALL);
  const page = await openProject(app, scratch.project);
  await say(page, '검색 고쳐줘');
  const report = await openReport(page);
  await expect(report).toContainText('search.js');
  await expect(report).toContainText('git 기록이 없어');
  await expect(report.getByRole('button')).toHaveCount(0);
  await app.close();
});

test('a search marks words in the conversation, steps from the newest back, and gives the keyboard back', async () => {
  const scratch = makeScratch();
  const long = Array.from({ length: 40 }, (_, n) => `- 줄 ${n + 1}`).join('\n');
  const app = await launchApp(scratch.db, {
    리드: [{ text: `**로그**인 검사는 서버에 둡니다.\n${long}` }, { text: 'LOGIN 로그인 끝' }],
  });
  const page = await openProject(app, scratch.project);
  await say(page, '어디에 둬?');
  await expect(page.getByText('줄 40', { exact: true })).toBeVisible();
  await say(page, '끝?');
  await expect(page.getByText('LOGIN 로그인 끝')).toBeVisible();
  await page.getByLabel('메시지').focus();
  await page.keyboard.press(FIND);
  const field = page.getByLabel('대화에서 찾기');
  await expect(field).toBeFocused();
  const count = page.locator('.find-count');
  const marked = () =>
    page.evaluate(() => [...CSS.highlights.get('found-now')!].map((r) => (r as Range).toString()).join());
  await field.fill('로그인');
  await expect(count).toHaveText('2/2');
  await field.press('Enter');
  // Bold splits the older one in two, which the search reads as one word
  await expect(count).toHaveText('1/2');
  expect(await marked()).toBe('로그인');
  await expect(page.getByText('인 검사는 서버에 둡니다.')).toBeInViewport();
  await field.fill('login');
  await expect(count).toHaveText('1/1');
  expect(await marked()).toBe('LOGIN');
  await field.fill('없는 말');
  await expect(count).toHaveText('없음');
  await field.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(page.getByLabel('메시지')).toBeFocused();
  expect(await page.evaluate(() => CSS.highlights.size)).toBe(0);
  await app.close();
});

test('from the middle of a long answer one button goes back to the question it answers', async () => {
  const scratch = makeScratch();
  const long = Array.from({ length: 60 }, (_, n) => `- 줄 ${n + 1}`).join('\n');
  const app = await launchApp(scratch.db, { 리드: [{ text: long }] });
  const page = await openProject(app, scratch.project);
  const back = page.getByRole('button', { name: '이전 질문으로' });
  await say(page, '길게 말해줘');
  await expect(page.getByText('줄 60', { exact: true })).toBeInViewport();
  const question = page.getByLabel('나');
  await expect(question).not.toBeInViewport();
  await back.click();
  await expect(question).toBeInViewport({ ratio: 1 });
  await expect(back).toHaveCount(0);
  await app.close();
});

test('in the shortest window an empty session starts at its heading and scrolls to its last ask', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  const heading = page.getByRole('heading', { name: '무엇을 맡길까요?' });
  await expect(heading).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(420, 640));
  await expect(heading).toBeInViewport({ ratio: 1 });
  // Taller words, since how much of it runs over depends on the system's own font
  await page.addStyleTag({ content: '.chat-start p { padding-bottom: 80px; }' });
  // Only the edge with more past it fades
  const start = page.locator('.chat-start');
  await expect(start).toHaveCSS('--fade-start', '0px');
  await expect(start).toHaveCSS('--fade-end', '16px');
  const last = page.getByRole('button', { name: /README/ });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await app.close();
});
