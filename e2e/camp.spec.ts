import { expect, test, type Page } from '@playwright/test';
import { CHANGE, launchApp, makeScratch, openProject, openTab, taskRow } from './launch';

// 코드 작성 waits on an approval, and once it is given is at work until the test ends
const SCRIPT = {
  리드: [
    {
      call: {
        name: 'start_task',
        input: { original: '원문', title: '자료 조사', request: 'x', steps: CHANGE },
      },
      text: '시작했습니다.',
    },
  ],
  '코드 작성': [{ tool: { name: 'WebFetch', input: { url: 'https://example.com' } }, wait: 60_000, text: '' }],
};
const RESEARCH = {
  call: { name: 'start_task', input: { original: '원문', title: '자료 조사', request: 'x', kind: 'research' } },
  text: '시작했습니다.',
};
type Where = { name: string; state: string; ended?: string; x: number; y: number } | null;

test('a nickname change shows over the head at once, and a click on someone leads to their card, their task, or themselves', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, SCRIPT);
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  const where = (key: string) =>
    page.evaluate((k) => (window as unknown as { camp?: (k: string) => Where }).camp?.(k), key);
  await expect.poll(async () => (await where('researcher'))?.name).toBe('이안');
  // The camp draws with WebGL, so a canvas left on 2D would mean the old painter came back
  const gl = await page.evaluate(() => {
    const c = document.querySelector('.camp-canvas canvas') as HTMLCanvasElement;
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  });
  expect(gl).toBe(true);
  await page.getByLabel('조사 설정').click();
  await page.getByLabel('조사 이름').fill('나래');
  await page.getByLabel('조사 이름').press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  await expect.poll(async () => (await where('researcher'))?.name).toBe('나래');

  await openTab(page, '대화');
  await page.getByLabel('메시지').fill('자료 조사해줘');
  await page.getByLabel('메시지').press('Enter');
  await expect(taskRow(page, '자료 조사')).toBeVisible();
  await openTab(page, '크루');
  // Whoever is clicked may be walking, or behind another, so it is tried until it lands
  const pick = async (key: string, then: () => Promise<void>) =>
    expect(async () => {
      // A neighbour walking in front took the last click, and their dialog covers the camp
      const other = page.getByRole('dialog').getByRole('button', { name: '닫기' });
      if (await other.isVisible()) await other.click();
      const at = (await where(key))!;
      await page.mouse.move(at.x, at.y);
      expect(await page.locator('.camp-canvas').evaluate((e) => getComputedStyle(e).cursor)).toBe('pointer');
      await page.mouse.click(at.x, at.y);
      await then();
    }).toPass({ timeout: 40_000, intervals: [50] });

  // Waiting on the user, 코드 작성 and 리드 say so in the camp and on the legend, and a click brings the card
  await expect.poll(async () => (await where('coder'))?.state).toBe('waiting');
  expect((await where('interpreter'))?.state).toBe('waiting');
  await expect(page.getByLabel('코드 작성 설정')).toContainText('답변 대기');
  await expect(page.locator('.legend .ui-fold-head')).toHaveText('크루 답변 1건 대기');
  // The legend out of the way
  await page.getByRole('button', { name: '크루' }).click();
  const card = page.locator('[data-question]').filter({ hasText: 'example.com', visible: true });
  await pick('coder', () => expect(card).toBeInViewport({ timeout: 3_000 }));

  // At work, the task's log
  await card.getByRole('button').first().click();
  await openTab(page, '크루');
  await expect.poll(async () => (await where('coder'))?.state).toBe('working');
  await pick('coder', () => expect(page.getByLabel('업무 선택')).toContainText('#1', { timeout: 500 }));
  await expect(page.getByLabel('업무 로그')).toContainText('코드 작성');
  await openTab(page, '크루');

  // With nothing to do, who they are; the pointer says when nobody is there
  await pick('writer', () => expect(page.getByRole('dialog')).toContainText('문서 작성', { timeout: 500 }));
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();
  const ground = (await page.locator('.camp-canvas').boundingBox())!;
  await page.mouse.move(ground.x + 8, ground.y + ground.height - 10);
  await expect.poll(() => page.locator('.camp-canvas').evaluate((e) => getComputedStyle(e).cursor)).toBe('auto');
  await app.close();
});

test('리드 shows at work while answering, and how a task ended stays over them until the user says something', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db, {
    리드: [{ ...RESEARCH, wait: 3000 }, { text: '끝났습니다.' }, { text: '별말씀을요.', wait: 3000 }],
    조사: [{ structured: { summary: '조사', body: '찾았습니다', verdict: 'pass', points: [], files: [], checks: [] } }],
  });
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  const front = () => page.evaluate(() => (window as unknown as { camp?: (k: string) => Where }).camp?.('interpreter'));
  await expect.poll(front).toBeTruthy();
  await openTab(page, '대화');
  await page.getByLabel('메시지').fill('자료 조사해줘');
  await page.getByLabel('메시지').press('Enter');
  await openTab(page, '크루');
  await expect.poll(async () => (await front())?.state).toBe('working');
  await expect(page.getByLabel('리드 설정')).toContainText('답변하는 중');
  await expect(page.locator('.messages')).toContainText('끝났습니다.');
  await expect.poll(async () => (await front())?.state).toBe('idle');
  expect((await front())?.ended).toBe('report');
  await openTab(page, '대화');
  await page.getByLabel('메시지').fill('고마워요');
  await page.getByLabel('메시지').press('Enter');
  await openTab(page, '크루');
  await expect.poll(async () => (await front())?.ended).toBeUndefined();
  await app.close();
});

type Camp = {
  screen: (x: number, y: number) => { x: number; y: number };
  shadows: (on: boolean) => void;
};

test('the fire throws a log shadow away from it, and leaves the ground on its own side lit', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  await page.getByRole('button', { name: '크루' }).click();
  await expect
    .poll(() => page.evaluate(() => typeof (window as unknown as { camp?: Camp }).camp?.screen))
    .toBe('function');
  // The middle of the log east of the fire, and the fire's, from layout.js; its shadow falls down the screen, clear of the log
  const log = { x: 20.4, y: 15.65 },
    fire = { x: 15, y: 15 },
    d = Math.hypot(log.x - fire.x, log.y - fire.y),
    away = { x: (log.x - fire.x) / d, y: (log.y - fire.y) / d };
  const spots = [1.3, -1.3].map((k) => ({ x: log.x + away.x * k, y: log.y + away.y * k }));
  // The screenshot is read back in the page, which can decode it without a library
  const brightness = async (on: boolean) => {
    await page.evaluate((v) => (window as unknown as { camp: Camp }).camp.shadows(v), on);
    // Drawn at once, and on the screen by the next frame
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const points = await page.evaluate(
      (s) => s.map((p) => (window as unknown as { camp: Camp }).camp.screen(p.x, p.y)),
      spots,
    );
    const png = (await page.screenshot()).toString('base64');
    return page.evaluate(
      async ({ png, points }) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + png;
        await img.decode();
        const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }),
          d = c.getContext('2d')!,
          k = img.width / innerWidth;
        d.drawImage(img, 0, 0);
        return points.map((p) => {
          const v = d.getImageData(Math.round(p.x * k) - 2, Math.round(p.y * k) - 2, 5, 5).data;
          let sum = 0;
          for (let i = 0; i < v.length; i += 4) sum += v[i] + v[i + 1] + v[i + 2];
          return sum / (v.length / 4);
        });
      },
      { png, points },
    );
  };
  await expect(async () => {
    const [behind, before] = await brightness(false),
      [behindShaded, beforeShaded] = await brightness(true);
    expect(behindShaded).toBeLessThan(behind * 0.8);
    expect(beforeShaded).toBeGreaterThan(before * 0.95);
  }).toPass({ timeout: 15_000 });
  await app.close();
});

// How bright the camp is below the legend: red, green, and blue together, averaged over it
async function brightness(page: Page) {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async (png) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + png;
    await img.decode();
    const r = document.querySelector('.camp-canvas')!.getBoundingClientRect(),
      k = img.width / innerWidth,
      c = Object.assign(document.createElement('canvas'), { width: r.width * k, height: (r.height / 2) * k }),
      d = c.getContext('2d', { willReadFrequently: true })!;
    d.drawImage(img, -r.left * k, -(r.top + r.height / 2) * k);
    const v = d.getImageData(0, 0, c.width, c.height).data;
    let sum = 0;
    for (let i = 0; i < v.length; i += 4) sum += v[i] + v[i + 1] + v[i + 2];
    return sum / (v.length / 4);
  }, png);
}

test('the camp comes back after the graphics process is lost', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  await expect.poll(() => brightness(page)).toBeGreaterThan(60);
  // Every picture in place before it is taken away
  await page.waitForTimeout(3000);
  const before = await brightness(page);
  await page.evaluate(() =>
    document
      .querySelector('.camp-canvas canvas')!
      .addEventListener('webglcontextrestored', () => document.body.setAttribute('data-restored', '')),
  );
  await app.evaluate(({ app }) => process.kill(app.getAppMetrics().find((m) => m.type === 'GPU')!.pid, 'SIGKILL'));
  await expect(page.locator('body[data-restored]')).toBeAttached({ timeout: 15_000 });
  await expect.poll(() => brightness(page), { timeout: 15_000 }).toBeGreaterThan(before * 0.93);
  await app.close();
});

test('dragging the edge of the window keeps the camp standing, without starting it over at each size', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  await expect.poll(() => brightness(page)).toBeGreaterThan(60);
  // The painters are done and gone, so any seen from here on are the drag's
  await expect.poll(() => page.workers().length).toBe(0);
  let started = 0;
  page.on('worker', () => started++);
  const canvas = page.locator('.camp-canvas canvas');
  for (let i = 1; i <= 40; i++) {
    await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), 1600 - i * 10);
    // The picture always fills its place, so no bare band shows beside it
    if (i % 10 === 0) {
      expect(await brightness(page)).toBeGreaterThan(55);
      await expect
        .poll(() => canvas.evaluate((c) => Math.abs(c.clientWidth - c.parentElement!.clientWidth)))
        .toBeLessThan(1);
    }
  }
  await page.waitForTimeout(1500);
  // The way down passes two sizes the pictures are painted at, and each asks for one pool of four at most
  expect(started).toBeLessThanOrEqual(8);
  await app.close();
});

test('a window moved to a screen of another scale draws the camp again for it', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await openProject(app, scratch.project);
  await openTab(page, '크루');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await expect.poll(() => brightness(page)).toBeGreaterThan(60);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await expect
    .poll(() =>
      page.locator('.camp-canvas canvas').evaluate((c) => (c as HTMLCanvasElement).width / Math.max(1, c.clientWidth)),
    )
    .toBeCloseTo(2, 1);
  await expect.poll(() => brightness(page)).toBeGreaterThan(60);
  expect(errors).toEqual([]);
  await app.close();
});

test('asked for less motion, nobody strolls, the flames hold still, and the camp is drawn only now and then', async () => {
  const scratch = makeScratch();
  const app = await launchApp(scratch.db);
  const page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openProject(app, scratch.project);
  await openTab(page, '크루');
  const everyone = () =>
    page.evaluate(() =>
      ['interpreter', 'conductor', 'researcher', 'coder', 'writer', 'reviewer', 'tester', 'librarian'].map((k) =>
        (window as unknown as { camp?: (k: string) => Where }).camp?.(k),
      ),
    );
  await expect.poll(async () => (await everyone()).every(Boolean)).toBe(true);
  // Whoever set off before the wish was heard arrives first
  let then = await everyone();
  await expect(async () => {
    await page.waitForTimeout(1000);
    const now = await everyone(),
      same = JSON.stringify(now) === JSON.stringify(then);
    then = now;
    expect(same).toBe(true);
  }).toPass({ timeout: 20_000 });
  // Long enough that someone would have strolled off: a whim comes every 9 to 26 s, to each of ten
  await page.waitForTimeout(14_000);
  expect(await everyone()).toEqual(then);
  // The torches' flames, from layout.js: six round the fire, some of which someone's blink may show behind
  const flames = await page.evaluate(() =>
    [24, 90, 150, 210, 270, 330].map((deg) => {
      const a = (deg * Math.PI) / 180,
        at = (window as unknown as { camp: { screen: (x: number, y: number, z: number) => { x: number; y: number } } })
          .camp;
      return at.screen(15 + 7.6 * Math.cos(a), 15 + 7.6 * Math.sin(a), 56);
    }),
  );
  const look = () =>
    Promise.all(
      flames.map(async (p) =>
        (await page.screenshot({ clip: { x: p.x - 8, y: p.y - 10, width: 16, height: 20 } })).toString('base64'),
      ),
    );
  const first = await look();
  await page.waitForTimeout(700);
  const second = await look();
  expect(first.filter((f, i) => f === second[i]).length).toBeGreaterThanOrEqual(5);
  // Counted by the display's beats on which anything reached the graphics card; blinks still need about 15 a second
  const frames = () =>
    page.evaluate(async () => {
      const gl = WebGL2RenderingContext.prototype,
        real = gl.drawElements;
      let drew = false,
        count = 0;
      gl.drawElements = function (...a) {
        drew = true;
        return real.apply(this, a);
      };
      const start = performance.now();
      while (performance.now() - start < 2000) {
        await new Promise(requestAnimationFrame);
        if (drew) count++;
        drew = false;
      }
      gl.drawElements = real;
      return count / 2;
    });
  // Small talk glides a tag now and then, which draws more for a moment
  await expect.poll(frames).toBeLessThan(20);
  await app.close();
});
