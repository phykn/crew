import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { answerFolderDialog, launchApp, makeScratch, openProject } from './launch';

const startTask = (title: string) => ({
  call: { name: 'start_task', input: { original: '원문', title, request: 'r' } },
  text: '시작했습니다.',
});
const ask = (question: string) => ({
  call: { name: 'ask_user', input: { question, options: ['파랑', '초록'] } },
  text: '정했습니다.',
});
// A task whose one step outlasts the test
const LONG = {
  통역: [startTask('자료 조사'), { text: '보고' }],
  지휘: [{ structured: { summary: '배정', body: '', kind: 'research' } }],
  조사: [{ wait: 60_000, structured: { summary: '조사', body: '', points: [], files: [], checks: [] } }],
};

const say = async (page: Page, text: string) => {
  await page.getByLabel('메시지').fill(text);
  await page.getByLabel('메시지').press('Enter');
};
// The menu's keys never reach the app from a test's keyboard, so its items are picked by name
const pick = (app: ElectronApplication, id: string) =>
  app.evaluate(({ Menu }, id) => Menu.getApplicationMenu()!.getMenuItemById(id)!.click(), id);
const visible = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? null);

test('closing the window while a task runs keeps it running, and a real quit asks first, naming the tasks at work', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, LONG, { CREW_ASK_QUIT: '1' });
  const page = await openProject(app, scratch.project);
  await say(page, '조사해줘');
  await expect(page.getByLabel('업무 자료 조사', { exact: true })).toContainText('진행 중');

  const close = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  const question = page.getByRole('alertdialog', { name: '종료 확인' });
  await close();
  if (process.platform === 'darwin') {
    // A Mac hides the window and works on; the Dock icon brings it back
    await expect.poll(() => visible(app)).toBe(false);
    await app.evaluate(({ app }) => void app.emit('activate'));
    await expect.poll(() => visible(app)).toBe(true);
    await expect(question).toHaveCount(0);
    await app.evaluate(({ app }) => app.quit());
  }
  await expect(question).toContainText('진행 중인 업무가 1건');
  // Longer than the app waits for a window that does not answer
  await page.waitForTimeout(3500);
  await question.getByRole('button', { name: '계속 일하기' }).click();
  await expect(question).toHaveCount(0);
  await expect(page.getByLabel('업무 자료 조사', { exact: true })).toContainText('진행 중');

  await app.evaluate(({ app }) => app.quit());
  const gone = new Promise((resolve) => app.process().once('exit', resolve));
  await question.getByRole('button', { name: '종료', exact: true }).click();
  await gone;
});

test('a window that does not answer never holds up a quit, and neither does the system going down', async () => {
  for (const how of ['stuck', 'shutdown'] as const) {
    const scratch = makeScratch();
    const app = await launchApp(scratch.db, LONG, { CREW_ASK_QUIT: '1' });
    const page = await openProject(app, scratch.project);
    await say(page, '조사해줘');
    await expect(page.getByLabel('업무 자료 조사', { exact: true })).toContainText('진행 중');
    const gone = new Promise((resolve) => app.process().once('exit', resolve));
    if (how === 'stuck') {
      page
        .evaluate(() => {
          for (;;);
        })
        .catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
      await app.evaluate(({ app }) => app.quit());
    } else {
      await app.evaluate(({ app, powerMonitor }) => {
        powerMonitor.emit('shutdown', { preventDefault() {} });
        app.quit();
      });
    }
    await gone;
  }
});

test('the menu speaks the window’s language, holds its commands and their keys, and offers no reload in a package', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, { 통역: [{ text: '네' }] }, { CREW_AS_PACKAGED: '1' });
  const page = await openProject(app, scratch.project);
  const items = () =>
    app.evaluate(({ Menu }) => {
      const all = (menu: Electron.Menu): Electron.MenuItem[] =>
        menu.items.flatMap((i) => [i, ...(i.submenu ? all(i.submenu) : [])]);
      return all(Menu.getApplicationMenu()!).map((i) => ({ label: i.label, key: i.accelerator, role: i.role }));
    });
  await expect.poll(async () => (await items()).map((i) => i.label)).toContain('파일');
  const korean = await items();
  expect(korean.filter((i) => i.key && !i.role).map((i) => `${i.label} ${i.key}`)).toEqual([
    '새 세션 CmdOrCtrl+N',
    '폴더 열기… CmdOrCtrl+O',
    '대화 CmdOrCtrl+1',
    '로그 CmdOrCtrl+2',
    '메모리 CmdOrCtrl+3',
    '워크플로우 CmdOrCtrl+4',
    '연결 CmdOrCtrl+5',
    '세션 목록 CmdOrCtrl+K',
    '메시지 입력 CmdOrCtrl+L',
  ]);
  const roles = korean.map((i) => i.role?.toLowerCase());
  for (const role of ['copy', 'paste', 'undo', 'selectall', 'zoomin', 'quit']) expect(roles).toContain(role);
  for (const role of ['reload', 'forcereload', 'toggledevtools']) expect(roles).not.toContain(role);

  await pick(app, 'log');
  await expect(page.getByRole('tab', { name: '로그' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: '로그' })).toBeFocused();
  await pick(app, 'message');
  await expect(page.getByLabel('메시지')).toBeFocused();
  await pick(app, 'sessions');
  await expect(page.getByRole('option', { name: '새 세션' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Behind a question nothing moves
  await page.getByRole('button', { name: '탐색기' }).click();
  await pick(app, 'log');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab', { name: '대화' })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('group', { name: '언어' }).getByRole('button', { name: 'ENG' }).click();
  await expect.poll(async () => (await items()).map((i) => i.label)).toContain('New Session');
  await app.close();
});

test('the message box has the focus from the start, and words typed right after a session or a folder is picked land there', async () => {
  const scratch = makeScratch();
  const other = path.join(path.dirname(scratch.project), 'other');
  fs.mkdirSync(other);
  let app = await launchApp(scratch.db, { 통역: [{ text: '네' }] });
  const page = await openProject(app, scratch.project);
  const box = page.getByLabel('메시지');
  await expect(box).toBeFocused();
  await say(page, 'fix the login page');
  await expect(page.getByLabel('세션')).toHaveText('fix the login page');

  // As soon as a hand is back on the keys: "f" on the picker would jump to the session whose name starts with it
  await page.getByLabel('세션').click();
  await page.getByRole('option', { name: '새 세션' }).click();
  await page.waitForTimeout(50);
  await page.keyboard.type('fix the tests', { delay: 40 });
  await expect(box).toHaveValue('fix the tests');
  await expect(page.getByLabel('세션')).toHaveText(/^빈 세션/);
  // By the keyboard alone
  await page.getByLabel('세션').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: '새 세션' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: 'fix the login page' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('세션')).toHaveText('fix the login page');
  await expect(box).toBeFocused();
  // Leaving the list without a pick goes back to the picker
  await page.getByLabel('세션').click();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('세션')).toBeFocused();

  await answerFolderDialog(app, other);
  await pick(app, 'openFolder');
  await expect(page.getByLabel('프로젝트')).toContainText('other');
  await expect(box).toBeFocused();
  // Closing the explorer gives the focus back to its button
  await page.getByRole('button', { name: '탐색기' }).press('Enter');
  await expect(page.getByLabel('이름으로 찾기')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '탐색기' })).toBeFocused();
  await app.close();

  app = await launchApp(scratch.db);
  const again = await app.firstWindow();
  await expect(again.getByLabel('메시지')).toBeFocused();
  // From the window's start it is one stop away, not behind the whole crew
  await again.locator('.titlebar .title').click();
  await expect(again.getByLabel('메시지')).not.toBeFocused();
  await again.keyboard.press('Tab');
  await again.keyboard.press('Enter');
  await expect(again.getByLabel('메시지')).toBeFocused();
  await app.close();
});

test('a card in another session is marked and told of, on the Dock icon too, and its notification opens it', async () => {
  const scratch = makeScratch();
  const other = path.join(path.dirname(scratch.project), 'other');
  fs.mkdirSync(other);
  const app = await launchApp(scratch.db, { 통역: [ask('어느 색으로 할까요?'), { text: '다른 답' }] });
  await app.evaluate(({ app, BrowserWindow, Notification }) => {
    Object.assign(globalThis, { notes: [], badge: 0 });
    const g = globalThis as unknown as { notes: Electron.Notification[]; badge: number };
    app.setBadgeCount = (n = 0) => ((g.badge = n), true);
    Notification.prototype.show = function (this: Electron.Notification) {
      g.notes.push(this);
    };
    BrowserWindow.getAllWindows()[0].isFocused = () => false;
  });
  const badge = () => app.evaluate(() => (globalThis as unknown as { badge: number }).badge);
  let page = await openProject(app, scratch.project);
  await say(page, '색 정하기');
  await expect(page.getByText('어느 색으로 할까요?')).toBeVisible();
  await expect.poll(badge).toBe(1);
  // The session the window shows says it on its own card
  await expect(page.getByRole('status').filter({ hasText: '대답을 기다립니다' })).toHaveCount(0);

  await page.getByLabel('세션').click();
  await page.getByRole('option', { name: '새 세션' }).click();
  await expect(page.getByLabel('세션, 대답 대기')).toHaveText(/^빈 세션/);
  await expect(page.getByRole('status')).toContainText('‘색 정하기’에서 대답을 기다립니다.');
  await page.getByLabel('세션').click();
  await expect(page.getByRole('option').first()).toHaveText(/^새 세션/);
  await expect(page.getByRole('option', { name: '색 정하기' })).toContainText('대답 대기');
  await page.keyboard.press('Escape');

  page = await openProject(app, other);
  await expect(page.getByLabel('프로젝트, 대답 대기')).toContainText('other');
  await expect(page.getByRole('status')).toContainText('‘색 정하기 — demo’');
  await page.getByLabel('프로젝트').click();
  await expect(page.getByRole('option', { name: /demo/ })).toContainText('대답 대기');
  await page.keyboard.press('Escape');

  const titles = await app.evaluate(() =>
    (globalThis as unknown as { notes: Electron.Notification[] }).notes.map((n) => n.title),
  );
  expect(titles).toEqual(['색 정하기']);
  await app.evaluate(() => {
    (globalThis as unknown as { notes: Electron.Notification[] }).notes[0].emit('click');
  });
  await expect(page.getByLabel('프로젝트')).toContainText('demo');
  await expect(page.getByLabel('세션')).toHaveText('색 정하기');
  await expect(page.getByRole('button', { name: '파랑' })).toBeFocused();
  await page.getByRole('button', { name: '파랑' }).click();
  await expect.poll(badge).toBe(0);
  await expect(page.getByRole('status').filter({ hasText: '대답을 기다립니다' })).toHaveCount(0);
  await app.close();
});

test('a slow login shell holds up neither the window nor its first words, only the crew', async () => {
  test.skip(process.platform === 'win32', 'Windows gives an app the whole environment');
  const scratch = makeScratch();
  const shell = path.join(path.dirname(scratch.db), 'shell');
  fs.writeFileSync(shell, '#!/bin/sh\nsleep 3\nexport CREW_FROM_SHELL=yes\nexec /bin/sh -c "$2"\n', { mode: 0o755 });
  const app = await launchApp(scratch.db, undefined, { CREW_AS_PACKAGED: '1', SHELL: shell });
  const page = await app.firstWindow();
  await expect(page.getByText('사용자 환경을 불러오는 중입니다…')).toBeVisible({ timeout: 1500 });
  expect(await app.evaluate(() => process.env.CREW_FROM_SHELL)).toBeUndefined();
  await expect(page.locator('.no-project:visible')).toBeVisible();
  expect(await app.evaluate(() => process.env.CREW_FROM_SHELL)).toBe('yes');
  await app.close();
});

test('the bar between the camp and the panel is dragged, moved by keys, put back, and stays where it was left', async () => {
  const scratch = makeScratch();
  let app = await launchApp(scratch.db);
  let page = await openProject(app, scratch.project);
  const camp = () => page.locator('.camp').evaluate((el) => el.getBoundingClientRect().width / innerWidth);
  const bar = page.getByRole('separator', { name: '캠프와 대화의 너비 조절' });
  expect(await camp()).toBeCloseTo(0.64, 2);
  const at = (await bar.boundingBox())!;
  await page.mouse.move(at.x + 3, at.y + 300);
  await page.mouse.down();
  await page.mouse.move(803, 300, { steps: 8 });
  await page.mouse.up();
  await expect.poll(camp).toBeCloseTo(0.5, 2);
  // Neither side can be pushed out of the window
  await page.mouse.move(803, 300);
  await page.mouse.down();
  await page.mouse.move(0, 300, { steps: 4 });
  await expect.poll(camp).toBeCloseTo(0.3, 2);
  await page.mouse.move(1599, 300, { steps: 4 });
  const panel = () => page.locator('.panel').evaluate((el) => el.getBoundingClientRect().width);
  await expect.poll(panel).toBeGreaterThan(400);
  await page.mouse.move(803, 300, { steps: 4 });
  await page.mouse.up();
  await bar.press('ArrowLeft');
  await expect.poll(camp).toBeCloseTo(0.48, 2);
  await app.close();

  app = await launchApp(scratch.db);
  page = await app.firstWindow();
  await expect(page.getByLabel('메시지')).toBeVisible();
  expect(await camp()).toBeCloseTo(0.48, 2);
  await page.getByRole('separator').dblclick();
  await expect.poll(camp).toBeCloseTo(0.64, 2);

  // Under each other in a narrow window, the same bar shares out the height
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(460, 900));
  await expect(page.getByRole('separator')).toHaveAttribute('aria-orientation', 'horizontal');
  const tall = () => page.locator('.camp').evaluate((el) => el.getBoundingClientRect().height);
  const before = await tall();
  await page.getByRole('separator').press('ArrowDown');
  await expect.poll(tall).toBeGreaterThan(before);
  await app.close();
  app = await launchApp(scratch.db);
  page = await app.firstWindow();
  await expect(page.getByLabel('메시지')).toBeVisible();
  // Put back is put back, and the narrow layout's share is its own
  expect(await camp()).toBeCloseTo(0.64, 2);
  await app.close();
});
