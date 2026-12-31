import { expect, test } from '@playwright/test';
import { launchApp, makeScratch, openProject, openTab } from './launch';

test('the legend lists the crew with their models, and its settings change nickname, model, hiring, and permissions', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  const roles = ['리드', '계획', '조사', '코드 작성', '문서 작성', '코드 검토', '문서 검토', '시험', '이미지', '기록'];
  await expect(page.locator('.legend-row .role')).toHaveText(roles);
  await expect(page.getByLabel('코드 작성 설정')).toContainText('Sonnet');
  await expect(page.locator('.legend .ui-fold-head')).toHaveText('크루 10명 고용');

  // Kept roles have no hiring switch
  await page.getByLabel('리드 설정').click();
  await expect(page.getByLabel('리드 고용')).toHaveCount(0);
  // The keyboard is inside the sheet, though in none of its fields
  await expect(page.getByRole('dialog')).toBeFocused();
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();

  await page.getByLabel('코드 작성 설정').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('코드 작성 이름').fill('망치');
  await dialog.getByLabel('코드 작성 이름').press('Enter');
  await dialog.getByLabel('코드 작성 모델').click();
  await page.getByRole('option', { name: 'Opus' }).click();
  // Every switch says once what it is, under the name of its row, and takes the keyboard
  const tools = dialog.getByRole('group', { name: '도구' });
  const run = tools.getByRole('checkbox', { name: '명령 실행', exact: true });
  // The model list gives the keyboard back as it closes, and Space would open it again
  await expect(dialog.getByLabel('코드 작성 모델')).toBeFocused();
  await run.press('Space');
  await expect(run).not.toBeChecked();
  await expect(page.getByLabel('권한 변경 기록')).toContainText('도구 -명령 실행');
  await expect(
    dialog.getByRole('group', { name: '스킬' }).getByRole('checkbox', { name: '코드 작성', exact: true }),
  ).toBeChecked();
  await dialog.getByText('지시문').click();
  await expect(dialog).toContainText('You are the crew');
  await dialog.getByLabel('브라우저 접근').click();
  await page.getByRole('option', { name: '읽기만' }).click();
  await expect(page.getByLabel('권한 변경 기록')).toContainText('외부 도구 +브라우저(읽기만)');
  await dialog.getByRole('button', { name: '닫기' }).click();
  await expect(page.getByLabel('코드 작성 설정')).toContainText('망치');
  await expect(page.getByLabel('코드 작성 설정')).toContainText('Opus');

  await page.getByLabel('시험 설정').click();
  await page.getByLabel('시험 고용').click();
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  await expect(page.getByLabel('시험 설정')).toContainText('미고용');
  await expect(page.locator('.legend .ui-fold-head')).toHaveText('크루 9명 고용');

  // A member let go comes back through the same switch
  await page.getByLabel('시험 설정').click();
  await page.getByLabel('시험 고용').click();
  await expect(page.getByLabel('시험 고용')).toBeChecked();
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  await expect(page.locator('.legend .ui-fold-head')).toHaveText('크루 10명 고용');

  // A wrong press is undone in one go, after a confirm
  await page.getByLabel('코드 작성 설정').click();
  await page.getByRole('dialog').getByRole('button', { name: '초기화' }).click();
  await page.getByLabel('초기화').getByRole('button', { name: '되돌리기' }).click();
  await expect(page.getByRole('dialog').getByLabel('브라우저 접근')).toHaveText('안 씀');
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  await expect(page.getByLabel('코드 작성 설정')).toContainText('지안');
  await expect(page.getByLabel('코드 작성 설정')).toContainText('Sonnet');
  await app.close();
});

test('in a narrow window the legend starts folded, so the camp stays in sight', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(460, 900));
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  await expect(page.locator('.legend .ui-fold-head')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.legend-row')).toHaveCount(0);
  await page.locator('.legend .ui-fold-head').click();
  await expect(page.locator('.legend-row')).toHaveCount(10);
  await app.close();
});

test('the legend stays folded as the user left it, the next time the app starts too', async () => {
  const scratch = makeScratch();
  const head = '.legend .ui-fold-head';
  let app = await launchApp(scratch.db);
  let page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  await page.locator(head).click();
  await expect(page.locator(head)).toHaveAttribute('aria-expanded', 'false');
  await app.close();
  app = await launchApp(scratch.db);
  page = await app.firstWindow();
  await openTab(page, '크루');
  await expect(page.locator(head)).toHaveAttribute('aria-expanded', 'false');
  // Narrowed and widened again it is still folded, and what is done in a narrow window is for the moment
  const width = (w: number) =>
    app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), w);
  await width(460);
  await page.locator(head).click();
  await expect(page.locator(head)).toHaveAttribute('aria-expanded', 'true');
  await width(1600);
  await expect(page.locator(head)).toHaveAttribute('aria-expanded', 'false');
  await page.locator(head).click();
  await expect(page.locator(head)).toHaveAttribute('aria-expanded', 'true');
  await app.close();
});

test('a window narrowed after the start folds the legend, and widened again opens it', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  await expect(page.locator('.legend .ui-fold-head')).toHaveAttribute('aria-expanded', 'true');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(460, 900));
  await expect(page.locator('.legend .ui-fold-head')).toHaveAttribute('aria-expanded', 'false');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 900));
  await expect(page.locator('.legend .ui-fold-head')).toHaveAttribute('aria-expanded', 'true');
  await app.close();
});
