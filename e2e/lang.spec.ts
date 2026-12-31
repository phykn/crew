import { expect, test } from '@playwright/test';
import { launchApp, makeScratch, openProject } from './launch';

test("a first start speaks the system's language, Korean or else English, until the user picks one", async () => {
  // The last --lang is the one that counts
  for (const [system, tab] of [
    ['ko-KR', '대화'],
    ['fr', 'Talk to the lead'],
  ]) {
    const app = await launchApp(makeScratch().db, undefined, {}, [`--lang=${system}`]);
    await expect((await app.firstWindow()).getByRole('tab', { name: tab })).toBeVisible();
    await app.close();
  }
});

test('the title bar switches the window to English beside the window buttons, and it opens that way again', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  const toggle = page.getByRole('group', { name: '언어' });
  await expect(toggle.getByRole('button', { name: '한국어' })).toHaveAttribute('aria-pressed', 'true');

  // It ends where the window's own buttons begin, on the right on Windows, and the title starts after them on a Mac
  const edges = await page.evaluate(() => {
    const free = (
      navigator as unknown as { windowControlsOverlay: { getTitlebarAreaRect(): DOMRect } }
    ).windowControlsOverlay.getTitlebarAreaRect();
    const bar = document.querySelector('.titlebar')!;
    return {
      free: { left: free.left, right: free.right },
      lang: document.querySelector('.titlebar-lang')!.getBoundingClientRect().right,
      title: bar.firstElementChild!.getBoundingClientRect().left,
      gap: parseFloat(getComputedStyle(bar).paddingRight),
      width: innerWidth,
    };
  });
  expect(edges.lang + edges.gap).toBeCloseTo(edges.width, 0);
  expect(edges.lang).toBeLessThan(edges.free.right);
  expect(edges.title).toBeGreaterThan(edges.free.left);

  await toggle.getByRole('button', { name: 'ENG' }).click();
  await expect(page.getByRole('tab', { name: 'Talk to the lead' })).toBeVisible();
  await expect(page.getByLabel('Message')).toBeVisible();
  // Names handed to the main process follow, so the legend shows the English roles
  await page.getByRole('tab', { name: 'Crew' }).click();
  await expect(page.getByRole('button', { name: 'Lead settings' })).toBeVisible();
  await app.close();

  const again = await launchApp(scratch.db);
  const page2 = await again.firstWindow();
  await expect(page2.getByRole('tab', { name: 'Talk to the lead' })).toBeVisible();
  await page2.getByRole('group', { name: 'Language' }).getByRole('button', { name: '한국어' }).click();
  await expect(page2.getByRole('tab', { name: '대화' })).toBeVisible();
  await again.close();
});
