import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { launchApp, makeScratch, openProject } from './launch';

const SCRIPT = { 통역: [{ text: '안녕하세요' }, { text: '새 세션입니다' }] };

test('a slash lists the commands, Tab completes one, /clear opens a new session, and deleting a session shows what goes with it', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, SCRIPT);
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('안녕');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('안녕하세요')).toBeVisible();
  // Picked with the arrows, Enter runs it at once
  await page.getByLabel('메시지').fill('/');
  await expect(page.getByRole('listbox', { name: '명령' })).toContainText('/workflow');
  await page.getByLabel('메시지').press('ArrowDown');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByRole('tab', { name: '로그' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '대화' }).click();
  await page.getByLabel('메시지').fill('/cl');
  await page.getByLabel('메시지').press('Tab');
  await expect(page.getByLabel('메시지')).toHaveValue('/clear');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByLabel('세션')).toHaveText(/^빈 세션/);
  await expect(page.getByText('안녕하세요')).toHaveCount(0);

  await page.getByRole('button', { name: '탐색기' }).click();
  // Who worked in a session is folded under it
  await expect(page.getByLabel('프로젝트 목록')).not.toContainText('통역');
  await page.getByRole('button', { name: '안녕에서 일한 멤버' }).click();
  await expect(page.getByLabel('프로젝트 목록')).toContainText('통역');
  await page.getByRole('button', { name: '안녕 삭제' }).click();
  // The session named 안녕 holds two messages, and no task or log line
  await expect(page.getByLabel('삭제 확인')).toContainText('업무 0건, 로그 0건, 메시지 2건');
  await page.getByLabel('삭제 확인').getByRole('button', { name: '삭제', exact: true }).click();
  await expect(page.getByLabel('프로젝트 목록')).not.toContainText('안녕');
  await app.close();
});

test('a project whose folder was deleted is marked, cannot be picked or opened at start, and is removed in the explorer', async () => {
  const scratch = makeScratch();
  const gone = path.join(path.dirname(scratch.project), 'gone');
  fs.mkdirSync(gone);
  let app = await launchApp(scratch.db);
  await openProject(app, scratch.project);
  let page = await openProject(app, gone);
  await expect(page.getByLabel('프로젝트')).toContainText('gone');
  await app.close();
  fs.rmSync(gone, { recursive: true });

  // The app starts on a project it can open, though gone was the last one
  app = await launchApp(scratch.db);
  page = await app.firstWindow();
  await expect(page.getByLabel('프로젝트')).toContainText('demo');
  await page.getByLabel('프로젝트').click();
  await expect(page.getByRole('option', { name: /gone/ })).toHaveAttribute('data-disabled', '');
  await expect(page.getByRole('option', { name: /gone/ })).toContainText('폴더 없음');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '탐색기' }).click();
  await page.getByRole('button', { name: 'gone 삭제' }).click();
  await expect(page.getByLabel('삭제 확인')).toContainText('폴더의 파일은 그대로 둡니다');
  await page.getByLabel('삭제 확인').getByRole('button', { name: '삭제', exact: true }).click();
  await expect(page.getByLabel('프로젝트 목록')).not.toContainText('gone');
  await app.close();
});

const hb = (summary: string, more: Record<string, unknown> = {}) => ({
  structured: { summary, body: '', points: [], files: [], checks: [], ...more },
});
const pass = hb('통과', { verdict: 'pass', checks: ['ok'] });
const TASK = {
  통역: [
    {
      call: {
        name: 'start_task',
        input: { original: '원문', title: '검색 개선', request: 'r' },
      },
      text: '시작했습니다.',
    },
    { text: '끝났습니다.' },
  ],
  지휘: [{ structured: { summary: '배정', body: '', kind: 'code', size: 'small' } }],
  '코드 작성': [hb('수정')],
  '코드 검토': [pass],
  시험: [pass],
  표준: [pass],
};

test("the explorer lists a session's members in columns: every role, nickname, and count starts where the one above it does", async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, TASK);
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('검색 고쳐줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('끝났습니다.')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '탐색기' }).click();
  await page.getByRole('button', { name: /에서 일한 멤버$/ }).click();
  await expect(page.locator('.tree-agent')).toHaveCount(6);
  const offsets = await page.locator('.tree-agent').evaluateAll((cells) =>
    cells.map((c) => {
      const left = c.getBoundingClientRect().left;
      return [...c.children].map((k) => Math.round(k.getBoundingClientRect().left - left));
    }),
  );
  for (const o of offsets) expect(o).toEqual(offsets[0]);
  const lefts = await page
    .locator('.tree-agent')
    .evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().left));
  // The second row starts under the first: a cell's left edge is one of the first row's
  const first = lefts.filter(
    (l) => l < lefts[0] + 1 || lefts.indexOf(l) < lefts.findIndex((x, i) => i > 0 && x <= lefts[0] + 1),
  );
  for (const l of lefts) expect(first.some((f) => Math.abs(f - l) < 1)).toBe(true);
  await app.close();
});

test('the explorer finds a session by its name, changes the name in place, and says what each is at', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, {
    통역: [
      { text: '네' },
      { call: { name: 'ask_user', input: { question: '무슨 색?', options: ['파랑', '초록'] } }, text: '정함' },
    ],
  });
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('로그인 화면');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('네', { exact: true })).toBeVisible();
  await page.getByLabel('세션').click();
  await page.getByRole('option', { name: '새 세션' }).click();
  await expect(page.getByLabel('세션')).toHaveText(/^빈 세션/);
  await page.getByLabel('메시지').fill('색 정하기');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('무슨 색?')).toBeVisible();

  await page.getByRole('button', { name: '탐색기' }).click();
  const list = page.getByLabel('프로젝트 목록');
  // Whoever was talked with last comes first
  await expect(list.locator('.tree-session-name')).toHaveText(['색 정하기', '로그인 화면']);
  await expect(list.getByRole('button', { name: '색 정하기', exact: true })).toContainText('대답 대기');

  await page.getByRole('button', { name: '로그인 화면 이름 바꾸기' }).click();
  const name = page.getByLabel('바꿀 이름');
  await expect(name).toBeFocused();
  // Escape leaves the name as it was, and the explorer open
  await name.fill('잘못 쓴 이름');
  await name.press('Escape');
  await expect(list.locator('.tree-session-name')).toHaveText(['색 정하기', '로그인 화면']);
  await page.getByRole('button', { name: '로그인 화면 이름 바꾸기' }).click();
  await name.fill('가입 화면');
  await name.press('Enter');
  await expect(list.locator('.tree-session-name')).toHaveText(['색 정하기', '가입 화면']);
  await expect(page.getByRole('button', { name: '가입 화면 이름 바꾸기' })).toBeFocused();

  await page.getByLabel('이름으로 찾기').fill('가입');
  await expect(list.locator('.tree-session-name')).toHaveText(['가입 화면']);
  await page.getByLabel('이름으로 찾기').fill('없는 이름');
  await expect(page.getByText('찾는 이름이 없습니다.')).toBeVisible();
  // A project's own name keeps all its sessions
  await page.getByLabel('이름으로 찾기').fill('DEMO');
  await expect(list.locator('.tree-session-name')).toHaveCount(2);
  await list.getByRole('button', { name: '가입 화면', exact: true }).click();
  await expect(page.getByLabel('세션, 대답 대기')).toHaveText('가입 화면');
  await expect(page.getByLabel('메시지')).toBeFocused();
  await app.close();
});
