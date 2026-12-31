import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { CHANGE, launchApp, makeScratch, openProject, openReport } from './launch';

const hb = (summary: string, more: Record<string, unknown> = {}) => ({
  structured: { summary, body: '', points: [], files: [], checks: [], ...more },
});
const pass = hb('통과', { verdict: 'pass', checks: ['ok'] });
const SCRIPT = {
  리드: [
    {
      call: {
        name: 'start_task',
        input: { original: '원문', title: '검색 개선', request: 'r', steps: CHANGE },
      },
      text: '업무를 시작했습니다.',
    },
    { text: '검색을 고쳤습니다.' },
  ],
  // The write goes through the guard, so the task knows the file as its own
  '코드 작성': [
    {
      tool: { name: 'Write', input: { file_path: 'search.js' } },
      write: { file: 'search.js', text: 'v1 고침\n' },
      ...hb('수정'),
    },
  ],
  '코드 검토': [pass],
  시험: [pass],
  표준: [pass],
};

// A scratch project committed once, as the user's repository would be
function gitScratch() {
  const scratch = makeScratch({ 'search.js': 'v0\n' });
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: scratch.project,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'u',
        GIT_AUTHOR_EMAIL: 'u@x',
        GIT_COMMITTER_NAME: 'u',
        GIT_COMMITTER_EMAIL: 'u@x',
      },
    });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'start');
  return scratch;
}

test('in a git project a file named in the log opens its diff in a popup', async () => {
  const scratch = gitScratch();
  const app = await launchApp(scratch.db, SCRIPT);
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('검색 고쳐줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('검색을 고쳤습니다.')).toBeVisible({ timeout: 15_000 });
  // The report leads to the task, which names the changed file, one click from its diff
  await (await openReport(page)).getByRole('button', { name: 'search.js' }).click();
  await expect(page.getByRole('dialog').locator('.diff-line[data-kind="add"]')).toHaveText('v1 고침');
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: '로그' }).click();
  await page.getByRole('button', { name: /코드 작성 완료/ }).click();
  await page.getByRole('button', { name: 'search.js' }).click();
  const popup = page.getByRole('dialog');
  await expect(popup.getByRole('heading')).toHaveText('search.js');
  await expect(popup.locator('.ui-badge')).toHaveText(['수정', 'v1']);
  await expect(popup).toContainText('검색 개선');
  await expect(popup.locator('.diff-line[data-kind="del"]')).toHaveText('v0');
  await expect(popup.locator('.diff-line[data-kind="add"]')).toHaveText('v1 고침');
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  await app.close();
});

test('notes on selected lines of the diff reopen the task with them', async () => {
  const scratch = gitScratch();
  const app = await launchApp(scratch.db, {
    리드: [...SCRIPT.리드, { text: '메모를 반영했습니다.' }],
    '코드 작성': [...SCRIPT['코드 작성'], hb('반영')],
    '코드 검토': [pass, pass],
    시험: [pass, pass],
  });
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('검색 고쳐줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('검색을 고쳤습니다.')).toBeVisible({ timeout: 15_000 });
  await (await openReport(page)).getByRole('button', { name: 'search.js' }).click();
  const popup = page.getByRole('dialog');
  await expect(popup.getByRole('button', { name: '선택한 줄에 메모' })).toBeDisabled();
  // Three clicks select the whole line, as a drag across it would
  await popup.locator('.diff-line[data-kind="add"]').click({ clickCount: 3 });
  await popup.getByRole('button', { name: '선택한 줄에 메모' }).click();
  await popup.getByRole('textbox').fill('대소문자 무시');
  await expect(popup.locator('.diff-line[data-noted]')).toHaveCount(1);
  // Escape leaves the box, not the popup, and the words are there on the way back
  await popup.getByRole('textbox').press('Escape');
  await expect(popup.getByRole('textbox')).toHaveCount(0);
  await popup.locator('.diff-line[data-kind="add"]').click({ clickCount: 3 });
  await popup.getByRole('button', { name: '선택한 줄에 메모' }).click();
  await expect(popup.getByRole('textbox')).toHaveValue('대소문자 무시');
  await popup.getByRole('button', { name: '메모 추가' }).click();
  await expect(popup.locator('.diff-note')).toContainText('search.js 1줄');
  await popup.getByRole('button', { name: '메모 1개 보내기' }).click();
  await expect(popup).toHaveCount(0);
  await page.getByRole('tab', { name: '대화' }).click();
  await expect(page.getByText('메모를 반영했습니다.')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('tab', { name: '로그' }).click();
  await expect(page.getByText(/검색 개선 업무 다시 진행: .*\+ 1 \| v1 고침/s)).toBeVisible();
  await app.close();
});

test('the popup goes through every file of the version, and a note stays with its lines meanwhile', async () => {
  const scratch = gitScratch();
  const files = { 'app/a.js': 'one\n\ttwo\n', 'search.js': 'v1\n', 'z.js': 'last\n' };
  const app = await launchApp(scratch.db, {
    ...SCRIPT,
    '코드 작성': [{ write: Object.entries(files).map(([file, text]) => ({ file, text })), ...hb('수정') }],
  });
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('검색 고쳐줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('검색을 고쳤습니다.')).toBeVisible({ timeout: 15_000 });
  await (await openReport(page)).getByRole('button', { name: 'app/a.js' }).click();
  const popup = page.getByRole('dialog');
  const list = popup.getByRole('navigation', { name: '바뀐 파일' });
  await expect(list).toContainText('1 / 3');
  await expect(list.getByRole('button', { name: /search\.js/ })).toContainText('+1 −1');
  await expect(list.getByRole('button', { name: /z\.js/ })).toContainText('추가');
  await expect(list.getByRole('button', { name: '이전 파일' })).toBeDisabled();

  // The numbers and the signs are not part of the text, so what is copied is the code with its tabs
  await popup.locator('.diff-line').nth(1).click({ clickCount: 3 });
  expect(await page.evaluate(() => String(getSelection()).trimEnd())).toBe('\ttwo');
  await popup.getByRole('button', { name: '선택한 줄에 메모' }).click();
  await popup.getByRole('textbox').fill('이름 바꾸기');
  await list.getByRole('button', { name: '다음 파일' }).click();
  await expect(popup.getByRole('heading')).toHaveText('search.js');
  await expect(popup.getByRole('textbox')).toHaveValue('이름 바꾸기');
  await popup.getByRole('button', { name: '메모 추가' }).click();
  await expect(popup.getByLabel('보낼 메모')).toContainText('a.js 2줄');
  await expect(list.getByRole('button', { name: /a\.js/ })).toContainText('메모 1');

  await page.keyboard.press(']');
  await expect(popup.getByRole('heading')).toHaveText('z.js');
  await list.getByRole('button', { name: /z\.js/ }).press('ArrowUp');
  await expect(list.getByRole('button', { name: /search\.js/ })).toBeFocused();
  // The note leads back to its lines
  await popup.getByRole('button', { name: 'a.js 2줄' }).click();
  await expect(popup.getByRole('heading')).toHaveText('app/a.js');
  await expect(popup.locator('.diff-line[data-noted]')).toHaveCount(1);
  // Too narrow for the list, a picker takes its place
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(460, 900));
  await list.getByRole('combobox', { name: '바뀐 파일' }).click();
  await page.getByRole('option', { name: 'z.js' }).click();
  await expect(popup.getByRole('heading')).toHaveText('z.js');
  await app.close();
});

test('undo in a task’s window puts the task’s file back once confirmed', async () => {
  const scratch = gitScratch();
  const app = await launchApp(scratch.db, SCRIPT);
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('검색 고쳐줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('검색을 고쳤습니다.')).toBeVisible({ timeout: 15_000 });
  const report = await openReport(page);
  await report.getByRole('button', { name: '되돌리기' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('검색 개선 업무가 바꾼 파일 search.js');
  await confirm.getByRole('button', { name: '되돌리기' }).click();
  await expect(report).toContainText('되돌림');
  expect(fs.readFileSync(path.join(scratch.project, 'search.js'), 'utf8')).toBe('v0\n');
  await page.getByRole('tab', { name: '로그' }).click();
  await expect(page.locator('.log-text', { hasText: '검색 개선 업무 되돌림: search.js' })).toBeVisible();
  await app.close();
});
