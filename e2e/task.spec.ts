import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { CHANGE, launchApp, makeScratch, openProject, openTask } from './launch';

const hb = (summary: string, more: Record<string, unknown> = {}) => ({
  structured: { summary, body: '', points: [], files: [], checks: [], ...more },
});
const SCRIPT = {
  리드: [
    {
      call: {
        name: 'start_task',
        input: { original: '원문', title: '검색 개선', request: '빈 검색어는 전체 목록', kind: 'code' },
      },
      text: '업무를 시작했습니다.',
    },
    { text: '검색을 고쳤고 코드 검토와 시험을 통과했습니다.' },
  ],
  계획: [hb('계획')],
  '코드 검토': [hb('계획 통과', { verdict: 'pass' }), hb('코드 통과', { verdict: 'pass' })],
  // 코드 작성 reaches for a tool outside its role, which becomes an answer card
  '코드 작성': [
    {
      tool: { name: 'WebFetch', input: { url: 'https://example.com/docs' } },
      write: { file: 'search.js', text: 'v1' },
      // A summary that mentions failure is still a step that passed
      ...hb('실패하던 빈 검색 수정'),
    },
  ],
  시험: [hb('시험 통과', { verdict: 'pass', checks: ['npm test → 3 passed'] })],
  표준: [hb('스타일 통과', { verdict: 'pass' })],
};

test('a message puts a task on the list, its card lets it go on, and the log opens the handback', async () => {
  const scratch = makeScratch({ 'search.js': 'v0' });
  const app = await launchApp(scratch.db, SCRIPT);
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('빈 검색어는 전체 목록을 보여주게 바꿔줘');
  await page.getByLabel('메시지').press('Enter');

  const waiting = page.getByRole('region', { name: '나를 기다림' });
  await expect(waiting).toContainText('내 답변 대기');
  // A task's card stands in the task's window alone, which the list leads to from any screen
  await page.getByRole('tab', { name: '로그' }).click();
  await expect(waiting).toContainText('검색 개선');
  await page.getByRole('tab', { name: '대화' }).click();
  await expect(page.getByText('업무를 시작했습니다.')).toBeVisible();
  await expect(page.getByRole('button', { name: '허용', exact: true })).toHaveCount(0);
  await openTask(page, '검색 개선');
  await page.getByRole('button', { name: '허용', exact: true }).click();
  // The card keeps only the answer, so it reads as done
  await expect(page.getByRole('status').filter({ hasText: '✓ 허용' })).toBeVisible();
  await page.getByRole('tab', { name: '대화' }).click();
  await expect(page.getByText('검색을 고쳤고 코드 검토와 시험을 통과했습니다.')).toBeVisible();
  await expect(waiting).toHaveCount(0);
  await expect(page.getByRole('region', { name: '끝남' })).toContainText('검색 개선');

  await page.getByRole('tab', { name: '로그' }).click();
  // A step named for its role says the role once: 코드 작성 in the who column, then 완료
  const done = (role: string) =>
    page
      .locator('.log-row')
      .filter({ has: page.locator('.log-who', { hasText: new RegExp(`^${role}$`) }) })
      .filter({ has: page.locator('.log-mark[aria-label="완료"]') });
  const developed = done('코드 작성');
  await expect(developed).not.toHaveAttribute('data-bad', 'true');
  // Each line reads its time, then what became of it, then who did what
  await expect(developed.locator('.log-line > *').first()).toHaveText(/^\d\d:\d\d:\d\d$/);
  await expect(developed.locator('.log-mark')).toHaveAttribute('aria-label', '완료');
  await developed.locator('.log-line').click();
  await expect(page.getByLabel('업무 로그')).toContainText('search.js');
  await done('시험').locator('.log-line').click();
  await expect(page.getByLabel('업무 로그')).toContainText('npm test → 3 passed');

  await page.getByRole('tab', { name: '대화' }).click();
  await expect(page.getByText('검색을 고쳤고 코드 검토와 시험을 통과했습니다.')).toBeVisible();
  await app.close();
});

test('in a task’s window its member answers a question, and takes up a change that is checked again', async () => {
  const scratch = makeScratch({ 'search.js': 'v0' });
  const pass = hb('통과', { verdict: 'pass', checks: ['ok'] });
  const app = await launchApp(scratch.db, {
    리드: [
      {
        call: { name: 'start_task', input: { title: '검색 개선', request: '빈 검색어는 전체 목록', steps: CHANGE } },
        text: '시작했습니다.',
      },
      { text: '검색을 고쳤습니다.' },
      { text: '공백도 고쳤습니다.' },
    ],
    '코드 작성': [
      { write: { file: 'search.js', text: 'v1' }, ...hb('빈 검색어 처리') },
      { structured: { reply: '빈 글자만 봅니다.' } },
      { structured: { reply: '공백도 다루겠습니다.', change: '공백만 있어도 전체 목록' } },
      { write: { file: 'search.js', text: 'v2' }, ...hb('공백 처리') },
    ],
    '코드 검토': [pass, pass],
    시험: [pass, pass],
  });
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('검색 고쳐줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('검색을 고쳤습니다.')).toBeVisible();
  // The report leads to the task
  await page.getByRole('button', { name: /^업무 열기/ }).click();
  const talk = page.getByRole('log', { name: '검색 개선 업무 대화' });
  await expect(talk).toContainText('빈 검색어는 전체 목록');
  await expect(talk).toContainText('빈 검색어 처리');

  const ask = async (text: string) => {
    await page.getByLabel('업무에 할 말').fill(text);
    await page.getByLabel('업무에 할 말').press('Enter');
  };
  await ask('공백은?');
  await expect(talk).toContainText('빈 글자만 봅니다.');
  // A question changes nothing
  await expect(page.getByRole('region', { name: '끝남' })).toContainText('검색 개선');
  expect(fs.readFileSync(path.join(scratch.project, 'search.js'), 'utf8')).toBe('v1');
  await ask('공백도 해줘');
  await expect(talk).toContainText('공백도 다루겠습니다.');
  await expect(talk).toContainText('공백 처리');
  expect(fs.readFileSync(path.join(scratch.project, 'search.js'), 'utf8')).toBe('v2');
  await page.getByRole('tab', { name: '리드와 대화' }).click();
  await expect(page.getByText('공백도 고쳤습니다.')).toBeVisible();
  await app.close();
});
