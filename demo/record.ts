import type { ElectronApplication, Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

export const ASSETS = path.join(__dirname, 'video', 'assets');

// A moment in the recording, in seconds from the first frame; the video is cut on these
export type Marks = Record<string, number> & { stages?: Stage[]; places?: Place[] };
// A step the task card named while the crew worked: what it said, and when it said it
export type Stage = { text: string; at: number };
// Where each member stood in the window at a moment, so the video's camera can follow whoever works
export type Place = { at: number; who: Record<string, [number, number]> };

// The window is drawn at twice its size, so the video can move in on a face and stay sharp
export const SCALE = 2;
export const SIZE = { width: 1600, height: 900 };
export const SHARP = [`--force-device-scale-factor=${SCALE}`];

// What the video page needs from beside it: the app's own font and animation library
const BESIDE = ['galmuri/dist/Galmuri11.woff2', 'galmuri/dist/Galmuri11-Bold.woff2', 'gsap/dist/gsap.min.js'];

// Records the window through Chrome's screencast: Playwright's own video recording stalls an Electron window,
// and the screencast gives frames only when the picture changes, each as sharp as the window painted it
export async function record(page: Page) {
  const frames = path.join(ASSETS, 'frames');
  fs.rmSync(ASSETS, { recursive: true, force: true });
  fs.mkdirSync(frames, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const shot: { file: string; at: number }[] = [];
  cdp.on('Page.screencastFrame', ({ data, sessionId, metadata }) => {
    const file = `${String(shot.length).padStart(5, '0')}.jpg`;
    fs.writeFileSync(path.join(frames, file), Buffer.from(data, 'base64'));
    shot.push({ file, at: metadata.timestamp! });
    // A frame still on its way when the window closes has nobody left to thank
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 92,
    maxWidth: SIZE.width * SCALE,
    maxHeight: SIZE.height * SCALE,
    everyNthFrame: 1,
  });
  const marks: Marks = {};
  // The wall clock as the frames stamp it, so marks and frames sit on one timeline
  const now = () => Date.now() / 1000;
  return {
    marks,
    mark(name: string) {
      marks[name] = now();
    },
    // The stills after the take are not footage
    stop: () => cdp.send('Page.stopScreencast'),
    async finish(app: ElectronApplication) {
      await app.close();
      if (!shot.length) throw new Error('the screencast caught no frames');
      const first = shot[0].at;
      // Frames start at the first picture, so the marks move onto that same clock
      for (const [name, at] of Object.entries(marks)) if (typeof at === 'number') marks[name] = at - first;
      for (const entry of [...(marks.stages ?? []), ...(marks.places ?? [])]) entry.at -= first;
      // Frames come only when the picture changes, so each one is held until the next
      const list = shot.map(
        (f, i) => `file 'frames/${f.file}'\nduration ${((shot[i + 1]?.at ?? f.at + 0.1) - f.at).toFixed(3)}\n`,
      );
      fs.writeFileSync(path.join(ASSETS, 'frames.txt'), list.join('') + `file 'frames/${shot.at(-1)!.file}'\n`);
      for (const f of BESIDE)
        fs.copyFileSync(path.join(__dirname, '..', 'node_modules', f), path.join(ASSETS, path.basename(f)));
      fs.writeFileSync(path.join(ASSETS, 'marks.json'), JSON.stringify(marks));
    },
  };
}

// The task card says which step is running, and the camp says who stands where; the video is cut and its camera moved
// on these. Read by polling instead of watching one event, since a stage that lasts a second must still be caught
export async function watch(page: Page, members: string[]) {
  await page.evaluate((keys) => {
    type Spot = { x: number; y: number } | null;
    const seen = { stages: [] as { text: string; at: number }[], places: [] as object[] };
    Object.assign(window, { crewSeen: seen });
    setInterval(() => {
      const at = Date.now() / 1000;
      const text = document.querySelector('.task-pill')?.textContent?.trim();
      if (text && text !== seen.stages.at(-1)?.text) seen.stages.push({ text, at });
      const camp = (window as unknown as { camp: (key: string) => Spot }).camp;
      const spots = keys.map((key) => [key, camp(key)] as const).filter(([, spot]) => spot);
      seen.places.push({
        at,
        who: Object.fromEntries(spots.map(([key, spot]) => [key, [Math.round(spot!.x), Math.round(spot!.y)]])),
      });
    }, 100);
  }, members);
}

export async function seen(page: Page): Promise<{ stages: Stage[]; places: Place[] }> {
  return page.evaluate(() => (window as unknown as { crewSeen: { stages: Stage[]; places: Place[] } }).crewSeen);
}
