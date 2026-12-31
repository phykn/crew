import { expect, test } from '@playwright/test';
import { Store } from '../src/backend/adapters/sqlite/store';
import { launchApp, makeScratch, openProject } from './launch';

const LONG = Array.from({ length: 60 }, (_, n) => `- 줄 ${n + 1}`).join('\n');

test('a new session offers asks that fill the box, and an answer is laid out, its links opening in the browser', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, {
    리드: [{ text: '# 결과\n- 하나\n- 둘\n\n```\nnpm test\n```\n[문서](https://example.com/docs)를 보세요' }],
  });
  // The user's own browser is never opened by a test
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = async (url) => void opened.push(url);
  });
  const page = await openProject(app, scratch.project);
  await page.getByRole('button', { name: '이 프로젝트가 무엇인지 쉽게 설명해줘' }).click();
  await expect(page.getByLabel('메시지')).toHaveValue('이 프로젝트가 무엇인지 쉽게 설명해줘');
  await expect(page.getByLabel('메시지')).toBeFocused();
  await page.getByLabel('메시지').press('Enter');
  const answer = page.locator('.message.secretary');
  await expect(answer.getByRole('heading', { name: '결과' })).toBeVisible();
  await expect(answer.getByRole('listitem')).toHaveText(['하나', '둘']);
  await expect(answer.locator('pre')).toHaveText('npm test');
  await expect(page.getByText('무엇을 맡길까요?')).toHaveCount(0);
  await answer.getByRole('button', { name: '문서' }).click();
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
    .toEqual(['https://example.com/docs']);
  // Only a web page opens, whatever the window asks for
  const refused = await page.evaluate(() =>
    window.crew.call('link.open', { url: 'file:///etc/passwd' }).then(
      () => false,
      () => true,
    ),
  );
  expect(refused).toBe(true);
  await app.close();
});

test('scrolled up to read, one button goes back to the latest words', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, { 리드: [{ text: LONG }] });
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('길게');
  await page.getByLabel('메시지').press('Enter');
  const last = page.getByText('줄 60', { exact: true });
  await expect(last).toBeInViewport();
  const back = page.getByRole('button', { name: '맨 아래로' });
  await expect(back).toHaveCount(0);
  await page.locator('.messages').hover();
  await page.mouse.wheel(0, -800);
  await expect(last).not.toBeInViewport();
  await back.click();
  await expect(last).toBeInViewport();
  await expect(back).toHaveCount(0);
  await app.close();
});

test('the explorer opens the session picked in it, and with no project every tab about one offers to open a folder', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, { 리드: [{ text: '안녕하세요' }] });
  const first = await app.firstWindow();
  for (const name of ['로그', '메모리', '워크플로우']) {
    await first.getByRole('tab', { name }).click();
    await expect(first.locator('.no-project:visible').getByRole('button', { name: '폴더 열기' })).toBeVisible();
  }
  await first.getByRole('tab', { name: '대화' }).click();
  const page = await openProject(app, scratch.project);
  await page.getByLabel('메시지').fill('첫 질문');
  await page.getByLabel('메시지').press('Enter');
  await expect(page.getByText('안녕하세요')).toBeVisible();
  await page.getByLabel('세션').click();
  await page.getByRole('option', { name: '새 세션' }).click();
  await expect(page.getByText('안녕하세요')).toHaveCount(0);
  await page.getByRole('button', { name: '탐색기' }).click();
  await page.getByLabel('프로젝트 목록').getByRole('button', { name: '첫 질문', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('세션')).toHaveText('첫 질문');
  await expect(page.getByText('안녕하세요')).toBeVisible();
  await app.close();
});

test('the keyboard opens a workflow step and a member, and the open tasks never push the message box away', async () => {
  const scratch = makeScratch();
  const start = (title: string) => ({
    call: { name: 'start_task', input: { original: '원문', title, request: 'x', kind: 'research' } },
    text: '시작했습니다.',
  });
  const app = await launchApp(scratch.db, {
    리드: Array.from({ length: 6 }, (_, n) => start(`업무 ${n + 1}`)),
  });
  const page = await openProject(app, scratch.project);
  for (let n = 1; n <= 6; n++) {
    await page.getByLabel('메시지').fill(`부탁 ${n}`);
    await page.getByLabel('메시지').press('Enter');
    await expect(page.getByLabel(`업무 업무 ${n}`, { exact: true })).toBeAttached();
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 640));
  await expect(page.getByLabel('메시지')).toBeInViewport({ ratio: 1 });
  const share = await page.evaluate(() => {
    const height = (q: string) => document.querySelector(q)!.getBoundingClientRect().height;
    return height('.task-cards') / height('.chat');
  });
  expect(share).toBeLessThan(0.36);

  await page.getByRole('tab', { name: '워크플로우' }).click();
  const node = page.locator('.react-flow__node').first();
  // The canvas hides its steps until it has measured them, and a hidden one takes no focus
  await expect(node).toBeVisible();
  await node.focus();
  await page.keyboard.press('Enter');
  await expect(node).toHaveClass(/selected/);
  const side = page.getByLabel('단계 설정');
  await expect(side).toBeVisible();
  const steps = await page.locator('.react-flow__node').count();
  await side.getByRole('button', { name: '단계 삭제' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
  await expect(side).toHaveCount(0);
  await expect(page.locator('.react-flow__node')).toHaveCount(steps - 1);

  // The Delete key asks as the button does
  await node.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Delete');
  await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(steps - 1);

  // The connection sheets scroll to the last one in a short window
  await page.getByRole('tab', { name: '연결' }).click();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(420, 640));
  await page.locator('.connections').hover();
  await page.mouse.wheel(0, 2000);
  await expect(page.locator('.connection').last().getByRole('button').last()).toBeInViewport({ ratio: 1 });
  await app.close();
});

test('a long log opens on its newest rows, keeps the place as older ones come in, and shows only what the user picks', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, {});
  await openProject(app, scratch.project);
  await app.close();
  // Lines a week of work would leave, written straight into the scratch record
  const store = new Store(scratch.db);
  const [project] = store.listProjects();
  const [session] = store.listSessions(project.id);
  const coder = store.readMember(project.id, 'coder').id;
  const reviewer = store.readMember(project.id, 'reviewer').id;
  for (let n = 1; n <= 700; n++)
    store.addEvent({
      sessionId: session.id,
      taskId: null,
      memberId: n % 2 ? coder : reviewer,
      kind: n % 100 ? 'approved' : 'denied',
      say: { code: 'guard.denied', tool: `도구${n}`, reason: '까닭' },
      detail: null,
    });
  store.db.close();

  const again = await launchApp(scratch.db, {});
  const page = await again.firstWindow();
  await page.getByRole('tab', { name: '로그' }).click();
  const log = page.getByLabel('업무 로그');
  const rows = log.locator('.log-row');
  await expect(log.getByText('도구700 거부')).toBeInViewport();
  await expect(rows).toHaveCount(150);

  // Near the top older rows are drawn above, and what was being read stays where it was
  const first = log.getByText('도구560 거부');
  await first.scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(450);
  await expect(first).toBeInViewport();
  for (let n = 0; n < 4; n++) await log.evaluate((el) => el.scrollTo(0, 0));
  await expect(rows).toHaveCount(700);

  await page.getByLabel('보일 줄').click();
  await page.getByRole('option', { name: '대기·실패만' }).click();
  await expect(rows).toHaveCount(7);
  await page.getByLabel('보일 줄').click();
  await page.getByRole('option', { name: '코드 검토' }).click();
  await expect(rows).toHaveCount(150);
  await expect(rows.first().locator('.log-who')).toHaveText('코드 검토');
  await again.close();
});
