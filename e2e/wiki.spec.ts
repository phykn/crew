import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { CHANGE, launchApp, makeScratch, openProject, openTab } from './launch';

const hb = (summary: string) => ({ structured: { summary, body: '', points: [], files: [], checks: [] } });
// The second task is code, so its change also goes through every check
const pass = { structured: { summary: '통과', body: '', verdict: 'pass', points: [], files: [], checks: ['ok'] } };
const start = (title: string, steps: object[]) => ({
  call: { name: 'start_task', input: { original: '원문', title, request: title, steps } },
  text: '시작했습니다.',
});
// 리드 gives the first task to 시험 alone and the second to 코드 작성, with every check
const ALONE = [{ id: 'work', member: 'tester', label: '시험', does: 'x' }];
// The members only hand back; the librarian folds each finished task into the wiki on its own
const SCRIPT = {
  리드: [start('시험 방법 정리', ALONE), { text: '보고 1' }, start('명령 보완', CHANGE), { text: '보고 2' }],
  시험: [hb('정리'), pass],
  '코드 검토': [pass],
  '코드 작성': [hb('보완')],
  기록: [
    { call: { name: 'wiki_write', input: { title: '테스트 방법', body: 'npm test' } }, text: '정리' },
    { call: { name: 'wiki_write', input: { title: '테스트 방법', body: 'npm test\nnpm run test:e2e' } }, text: '보완' },
  ],
};

test('the librarian keeps one document with a change after each task, and the window only reads it', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, SCRIPT);
  const page = await openProject(app, scratch.project);
  for (const [say, done] of [
    ['테스트 방법 정리해줘', '보고 1'],
    ['e2e 명령도 넣어줘', '보고 2'],
  ]) {
    await page.getByLabel('메시지').fill(say);
    await page.getByLabel('메시지').press('Enter');
    await expect(page.locator('.message .bubble', { hasText: done }).first()).toBeVisible();
  }
  const check = async () => {
    await page.getByRole('tab', { name: '메모리' }).click();
    await expect(page.getByLabel('위키 목차').getByRole('button', { name: '테스트 방법' })).toHaveCount(1);
    const timeline = page.getByLabel('변경 타임라인').getByRole('listitem');
    await expect(timeline).toHaveCount(2);
    await expect(timeline.nth(0)).toContainText('수정');
    await expect(timeline.nth(1)).toContainText('생성');
    await expect(timeline.nth(1)).toContainText('기록');
    await expect(page.getByRole('button', { name: '+ 새 문서' })).toHaveCount(0);
    await page.getByLabel('위키 목차').getByRole('button', { name: '테스트 방법' }).click();
    await expect(page.getByLabel('위키 본문')).toContainText('npm run test:e2e');
    // The graph shows the document as a dot that opens it
    await page.getByRole('button', { name: '그래프' }).click();
    await page.getByLabel('위키 그래프').getByLabel('문서 테스트 방법').click();
    await expect(page.getByLabel('위키 본문')).toContainText('npm run test:e2e');
  };
  await check();
  await app.close();
});

const LOG = [
  '# Log',
  '## [2026-01-05T01:00:00.000Z] create | 가격 | librarian | task #1',
  '## [2026-01-05T02:00:00.000Z] create | 옛 방법 | librarian',
  '## [2026-01-05T03:00:00.000Z] delete | 옛 방법 | librarian',
  '## [2026-01-06T01:00:00.000Z] create | 배포 | librarian | task #2',
].join('\n\n');
const WIKI = {
  '.crew/wiki/가격.md': '가격 규칙. 배포 전에 [[배포]]를 봅니다.\n',
  '.crew/wiki/배포.md': '배포 순서.\n\n- `npm run make`로 만든다\n',
  '.crew/wiki/시험.md': `시험 방법.\n\n${Array.from({ length: 80 }, (_, n) => `- 줄 ${n + 1}`).join('\n')}\n\n[[아직 없음]]\n`,
  '.crew/wiki/log.md': `${LOG}\n`,
  '.crew/memory/coder.md': '- 검사는 한곳에 둔다\n',
  '.crew/memory/tester.md': '# 돌리는 법\n\n- `npm test`\n',
};

test('the wiki opens on what changed last, finds a document by its words, and keeps the place through a look elsewhere', async () => {
  const scratch = makeScratch(WIKI);
  const app = await launchApp(scratch.db, {});
  const page = await openProject(app, scratch.project);
  await page.getByRole('tab', { name: '메모리' }).click();
  const doc = page.getByLabel('위키 본문');
  const toc = page.getByLabel('위키 목차');
  await expect(doc.getByRole('heading', { name: '배포' })).toBeVisible();
  await expect(doc).toContainText('기록 · 업무 #2');
  await expect(toc.getByRole('button', { name: '가격' })).toContainText('1월 5일');

  // A title in the change list opens its document; one deleted since has nothing to open
  const timeline = page.getByLabel('변경 타임라인');
  await expect(timeline.getByRole('button', { name: '옛 방법' })).toHaveCount(0);
  await timeline.getByRole('button', { name: '가격' }).click();
  await expect(doc.getByRole('heading', { name: '가격' })).toBeVisible();
  await doc.getByRole('button', { name: '배포' }).click();
  await page.getByLabel('이 문서를 가리키는 문서').getByRole('button', { name: '가격' }).click();
  await expect(doc.getByRole('heading', { name: '가격' })).toBeVisible();

  // Words in the text find a document too, and Enter opens the first
  await page.getByLabel('문서 찾기').fill('줄 41');
  await expect(toc.getByRole('button')).toHaveCount(1);
  await expect(toc).toContainText('줄 41');
  await page.getByLabel('문서 찾기').press('Enter');
  await expect(doc.getByRole('heading', { name: '시험' })).toBeVisible();
  await page.getByLabel('문서 찾기').press('Escape');
  await expect(toc.getByRole('button')).toHaveCount(3);

  await doc.evaluate((el) => (el.scrollTop = 300));
  await page.getByRole('tab', { name: '대화' }).click();
  await page.getByRole('tab', { name: '메모리' }).click();
  await expect(doc.getByRole('heading', { name: '시험' })).toBeAttached();
  await expect.poll(() => doc.evaluate((el) => el.scrollTop)).toBe(300);

  // The graph keeps its zoom and the document open under it
  await page.getByRole('button', { name: '그래프' }).click();
  const graph = page.getByLabel('위키 그래프');
  await graph.getByLabel('문서 가격').click();
  await expect(doc.getByRole('heading', { name: '가격' })).toBeVisible();
  await expect(graph).toBeVisible();
  await graph.getByRole('button', { name: '크게' }).click();
  const place = () => graph.locator('.react-flow__viewport').evaluate((el) => getComputedStyle(el).transform);
  const zoom = () =>
    graph.locator('.react-flow__viewport').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
  await expect.poll(zoom).toBeGreaterThan(1.15);
  // The zoom glides, so it is read once at rest
  let last = '';
  await expect.poll(async () => last === (last = await place())).toBe(true);
  await page.getByRole('tab', { name: '로그' }).click();
  await page.getByRole('tab', { name: '메모리' }).click();
  await page.getByRole('button', { name: '멤버별' }).click();
  await page.getByRole('button', { name: '위키' }).click();
  await expect(doc.getByRole('heading', { name: '가격' })).toBeVisible();
  expect(await place()).toBe(last);
  await graph.getByLabel('문서 아직 없음').click();
  await expect(doc).toContainText('아직 쓰지 않은 문서입니다');
  await app.close();
});

test('a document and a member’s notes open in the user’s editor, and what was put right there shows on coming back', async () => {
  const scratch = makeScratch(WIKI);
  const app = await launchApp(scratch.db, {});
  // The user's own editor is never opened by a test
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openPath = async (file) => (opened.push(file), '');
  });
  const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
  const page = await openProject(app, scratch.project);
  const root = fs.realpathSync(path.join(scratch.project, '.crew'));
  await page.getByRole('tab', { name: '메모리' }).click();
  const doc = page.getByLabel('위키 본문');
  await doc.getByRole('button', { name: '파일 열기' }).click();
  await expect.poll(opened).toEqual([path.join(root, 'wiki', '배포.md')]);
  fs.writeFileSync(path.join(root, 'wiki', '배포.md'), '배포는 손으로 합니다.\n');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(doc).toContainText('배포는 손으로 합니다.');

  // The member dialog leads to that member's notes, also once the wiki was looked at in between
  const notes = page.getByLabel('멤버들의 기억');
  for (const again of [false, true]) {
    if (again) await page.getByRole('button', { name: '위키' }).click();
    await openTab(page, '크루');
    await page
      .locator('.legend')
      .getByRole('button', { name: /코드 작성/ })
      .click();
    await page.getByRole('dialog').getByRole('button', { name: '메모리' }).click();
    await expect(notes.getByRole('heading', { level: 3 })).toHaveText(['코드 작성']);
  }
  await notes.getByRole('button', { name: '파일 열기' }).click();
  await expect.poll(opened).toHaveLength(2);
  expect((await opened())[1]).toBe(path.join(root, 'memory', 'coder.md'));
  await page.getByLabel('멤버', { exact: true }).click();
  await page.getByRole('option', { name: '모든 멤버' }).click();
  await expect(notes.getByRole('heading', { level: 3 })).toHaveText(['코드 작성', '시험']);
  await app.close();
});
