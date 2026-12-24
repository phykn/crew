import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchApp, makeScratch, openProject } from './launch';

// Scripted, so the first message never reaches a real model
const SCRIPT = { 통역: [{ text: '네' }] };

test('an opened folder and its named sessions survive a restart', async () => {
  const scratch = makeScratch();
  let app = await launchApp(scratch.db, SCRIPT);
  let page = await openProject(app, scratch.project);
  await expect(page.getByLabel('프로젝트')).toContainText('demo');
  await expect(page.getByLabel('세션')).toHaveText(/^빈 세션/);

  await page.getByLabel('세션').click();
  await page.getByRole('option', { name: '새 세션' }).click();
  // Both sessions are named "빈 세션" until asked something, so the new one is open once the first is listed as another
  await page.getByLabel('세션').click();
  await expect(page.getByRole('option', { name: /^빈 세션/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByLabel('메시지').fill('로그인 화면 만들어줘');
  await page.getByLabel('메시지').press('Enter');
  // A session takes its name from the first thing asked in it
  await expect(page.getByLabel('세션')).toHaveText('로그인 화면 만들어줘');
  await app.close();

  app = await launchApp(scratch.db);
  page = await app.firstWindow();
  await expect(page.getByLabel('프로젝트')).toContainText('demo');
  await expect(page.getByLabel('세션')).toHaveText('로그인 화면 만들어줘');
  await page.getByLabel('세션').click();
  await expect(page.getByRole('option', { name: /^빈 세션/ })).toBeVisible();
  await app.close();
});

test("a newly opened folder shows only its own session, never the last folder's", async () => {
  const scratch = makeScratch();
  const other = path.join(path.dirname(scratch.project), 'other');
  fs.mkdirSync(other);
  const app = await launchApp(scratch.db, SCRIPT);
  let page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('로그인 화면 만들어줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByLabel('세션')).toHaveText('로그인 화면 만들어줘');

  page = await openProject(app, other);
  await expect(page.getByLabel('프로젝트')).toContainText('other');
  await expect(page.getByLabel('세션')).toHaveText(/^빈 세션/);
  await page.getByLabel('세션').click();
  // The menu lists other sessions of this folder only, and this new folder has none
  await expect(page.getByRole('option', { name: '새 세션' })).toBeVisible();
  await expect(page.getByRole('option', { name: '로그인 화면 만들어줘' })).toHaveCount(0);
  await app.close();
});

const hb = (summary: string) => ({ structured: { summary, body: '', points: [], files: [], checks: [] } });
const RESEARCH = {
  통역: [
    {
      call: { name: 'start_task', input: { original: '원문', title: '자료 조사', request: 'r' } },
      text: '시작',
    },
    { text: '보고' },
  ],
  지휘: [{ structured: { summary: '배정', body: '', kind: 'research' } }],
  조사: [{ call: { name: 'remember', input: { text: '짧은 답을 좋아함' } }, ...hb('조사 완료') }],
};

test('a filter or draft stays with its own session or project: the log, the memory, and the wiki start clean after a switch', async () => {
  const scratch = makeScratch();
  const other = path.join(path.dirname(scratch.project), 'other');
  fs.mkdirSync(other);
  const app = await launchApp(scratch.db, RESEARCH);
  let page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('자료 조사해줘');
  await page.getByLabel('메시지').press('Enter');
  // The words an empty session starts with hold this one too, for the moment they are still there
  await expect(page.getByText('보고', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: '로그' }).click();
  await page.getByLabel('업무 선택').click();
  await page.getByRole('option', { name: /#1/ }).click();
  await page.getByLabel('세션').click();
  await page.getByRole('option', { name: '새 세션' }).click();
  // A new session is for talking in, so it opens on the chat
  await expect(page.getByRole('tab', { name: '대화' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '로그' }).click();
  await expect(page.getByLabel('업무 선택')).toHaveText('모든 업무');

  await page.getByRole('tab', { name: '메모리' }).click();
  await page.getByRole('button', { name: '기억' }).click();
  await page.getByLabel('멤버', { exact: true }).click();
  await page.getByRole('option', { name: /조사/ }).click();
  await expect(page.locator('.memory')).toContainText('짧은 답을 좋아함');

  page = await openProject(app, other);
  await expect(page.getByLabel('프로젝트')).toContainText('other');
  await page.getByRole('button', { name: '기억' }).click();
  await expect(page.getByLabel('멤버', { exact: true })).toHaveText('모든 멤버');
  await app.close();
});
