import { expect, test } from '@playwright/test';
import { launchApp, makeScratch, openProject } from './launch';

// The panel's lines meet by rule, not by eye: checked from the boxes' edges rather than from pixels
test('a window under test is never seen, takes no focus, and stays out of the Dock', async () => {
  const app = await launchApp(makeScratch().db);
  await app.firstWindow();
  const seen = await app.evaluate(({ app, BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return {
      opacity: win.getOpacity(),
      focusable: win.isFocusable(),
      focused: win.isFocused(),
      dock: app.dock?.isVisible() ?? false,
    };
  });
  expect(seen).toEqual({ opacity: 0, focusable: false, focused: false, dock: false });
  await app.close();
});

test('the list on the left holds the way to every screen: the lead over the tasks, the tools at its foot, or side by side in a short window', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  const boxes = () => page.getByRole('tab').evaluateAll((tabs) => tabs.map((t) => t.getBoundingClientRect().toJSON()));
  await expect(page.getByRole('tab')).toHaveText(['리드와 대화', '크루', '로그', '메모리', '워크플로우', '연결']);
  const [lead, ...tools] = await boxes();
  for (const tool of tools) expect(tool).toMatchObject({ left: lead.left, width: lead.width, height: lead.height });
  const board = (await page.locator('.board').boundingBox())!;
  expect(tools.at(-1)!.bottom).toBeGreaterThan(board.y + board.height - lead.height);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1000, 600));
  await expect.poll(async () => new Set((await boxes()).slice(1).map((b) => b.top)).size).toBe(1);
  const whole = await page
    .locator('.ui-tab-name')
    .evaluateAll((names) => names.every((n) => n.scrollWidth <= n.clientWidth));
  expect(whole).toBe(true);
  await app.close();
});

test("the message box's words span its width above one row of buttons, and a mouse-picked tab shows no keyboard ring", async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
  await expect(page.getByLabel('메시지')).toHaveAttribute('placeholder', '리드에게 할 일을 말하세요');
  // The words run from the attach button's left edge to the send button's right edge, and the buttons sit below them
  const [text, attach, send] = [
    await box('.composer-text'),
    await box('.composer [aria-label="그림 첨부"]'),
    await box('.composer .ui-button--primary'),
  ];
  expect(text.x).toBeCloseTo(attach.x, 0);
  expect(text.x + text.width).toBeCloseTo(send.x + send.width, 0);
  expect(send.y).toBeGreaterThanOrEqual(text.y + text.height);
  expect(attach.y + attach.height / 2).toBeCloseTo(send.y + send.height / 2, 0);
  await page.getByRole('tab', { name: '로그' }).click();
  // Picked from the message box, which always shows focus, so only the drawn outline tells
  await expect(page.getByRole('tab', { name: '로그' })).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('tab', { name: '메모리' })).not.toHaveCSS('outline-style', 'none');
  await app.close();
});

test('every tab shows its name on one line, the open one in bold too', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  for (const name of ['대화', '크루', '로그', '메모리', '워크플로우', '연결']) {
    await page.getByRole('tab', { name }).click();
    const fits = await page
      .locator('.ui-tab .ui-tab-name')
      .evaluateAll((spans) =>
        spans.every((s) => s.getClientRects().length === 1 && s.scrollWidth <= s.parentElement!.clientWidth),
      );
    expect(fits).toBe(true);
  }
  await app.close();
});
