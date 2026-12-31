import { type ElectronApplication, type Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CHANGE, launchApp, makeScratch, openProject } from '../e2e/launch';
import { fillProject, keepVersions, seed } from './seed';

// How long the window takes at the things a user waits on, with a record as full as heavy use leaves it. Compare two
// builds on the same quiet computer; the numbers say nothing across computers.
const results: Record<string, number> = {};
const say = (name: string, value: number) => (results[name] = Math.round(value * 100) / 100);
const median = (list: number[]) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Probe = Window & {
  camp?: (who: string) => unknown;
  crew: { call: (name: string, args?: unknown) => Promise<unknown> };
  took: Promise<number>;
};

test.afterAll(() => {
  const file = path.join(__dirname, '..', 'test-results', 'bench.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  for (const [name, value] of Object.entries(results)) console.log(`${name.padEnd(34)} ${value}`);
});

const scratch = () => {
  const s = makeScratch({ 'src/login.tsx': 'export {};\n' });
  return s;
};

// From the program starting to its first words, and to the camp standing with everyone in it
async function start(db: string) {
  const app = await launchApp(db);
  const page = await app.firstWindow();
  const born = await app.evaluate(() => process.getCreationTime()!);
  await page.getByRole('tab', { name: '크루' }).click();
  const camp = await page.evaluate(
    () =>
      new Promise<number>((done) => {
        const look = () =>
          (window as unknown as Probe).camp?.('interpreter') ? done(Date.now()) : requestAnimationFrame(look);
        look();
      }),
  );
  const words = await page.evaluate(
    () => performance.timeOrigin + performance.getEntriesByName('first-contentful-paint')[0].startTime,
  );
  return { app, page, words: words - born, camp: camp - born };
}

// Total seconds each kind of process has spent, so a stretch of work is the difference between two readings
async function spent(app: ElectronApplication) {
  const list = await app.evaluate(({ app }) =>
    app.getAppMetrics().map((m) => ({
      type: m.type as string,
      cpu: m.cpu.cumulativeCPUUsage ?? 0,
      memory: m.memory.workingSetSize,
    })),
  );
  const cpu = (type: string) => list.filter((m) => m.type === type).reduce((n, m) => n + m.cpu, 0);
  return {
    main: cpu('Browser'),
    window: cpu('Tab'),
    gpu: cpu('GPU'),
    all: list.reduce((n, m) => n + m.cpu, 0),
    memory: list.reduce((n, m) => n + m.memory, 0) / 1024,
  };
}

async function busy(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  return async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    const of = (name: string) => (metrics.find((m) => m.name === name)?.value ?? 0) * 1000;
    return { task: of('TaskDuration'), script: of('ScriptDuration') };
  };
}

// From the click to the frame that shows what was asked for
async function until(page: Page, click: () => Promise<unknown>, ready: string) {
  await page.evaluate((ready) => {
    let clicked = 0;
    addEventListener('pointerdown', () => (clicked = performance.now()), { capture: true });
    addEventListener('click', () => (clicked ||= performance.now()), { capture: true });
    const is = new Function(`return ${ready}`) as () => boolean;
    (window as unknown as Probe).took = new Promise((done) => {
      const look = () => {
        if (clicked && is()) requestAnimationFrame(() => setTimeout(() => done(performance.now() - clicked)));
        else requestAnimationFrame(look);
      };
      look();
    });
  }, ready);
  await click();
  return page.evaluate(() => (window as unknown as Probe).took);
}

test('start', async () => {
  const small = scratch();
  seed(small.db, small.project, { tasks: 2, others: 1 });
  const big = scratch();
  seed(big.db, big.project);
  for (const [name, db] of [
    ['small record', small.db],
    ['big record', big.db],
  ]) {
    const runs = [];
    for (let i = 0; i < 4; i++) {
      const { app, words, camp } = await start(db);
      runs.push({ words, camp });
      await app.close();
    }
    say(`start, ${name}: first words ms`, median(runs.map((r) => r.words)));
    say(`start, ${name}: camp ms`, median(runs.map((r) => r.camp)));
  }
});

test('a long session', async () => {
  const { db, project } = scratch();
  seed(db, project);
  const { app, page } = await start(db);
  await page.getByText('긴 대화 마지막 말').waitFor();
  await pause(1500);
  const sessionId = await page.evaluate(
    async () => ((await (window as unknown as Probe).crew.call('last.read')) as { sessionId: number }).sessionId,
  );
  const work = await busy(page);

  for (const name of ['messages.list', 'tasks.list', 'events.list', 'camp.state', 'usage.list'])
    say(
      `call ${name} ms`,
      await page.evaluate(
        async ([name, sessionId]) => {
          const { call } = (window as unknown as Probe).crew;
          const from = performance.now();
          for (let i = 0; i < 20; i++) await call(name as string, { sessionId });
          return (performance.now() - from) / 20;
        },
        [name, sessionId],
      ),
    );

  // Typing
  const box = page.getByLabel('메시지');
  await box.focus();
  let from = await work();
  for (let i = 0; i < 50; i++) await page.keyboard.press('a');
  say('typing: window ms per key', ((await work()).task - from.task) / 50);
  await box.fill('');

  // A reply coming in, a few characters at a time
  from = await work();
  const worst = page.evaluate(
    () =>
      new Promise<number>((done) => {
        let last = performance.now();
        let worst = 0;
        const end = last + 2600;
        const look = () => {
          const now = performance.now();
          worst = Math.max(worst, now - last);
          last = now;
          if (now < end) requestAnimationFrame(look);
          else done(worst);
        };
        requestAnimationFrame(look);
      }),
  );
  await app.evaluate(async ({ BrowserWindow }, sessionId) => {
    const { webContents } = BrowserWindow.getAllWindows()[0];
    const words = '바뀐 파일은 **세 개**입니다.\n\n- `src/login.tsx`\n- 검사 추가\n\n';
    for (let i = 0; i < 400; i++) {
      webContents.send('stream', {
        sessionId,
        delta: words.slice((i * 5) % words.length, ((i * 5) % words.length) + 5),
      });
      await new Promise((next) => setTimeout(next, 5));
    }
  }, sessionId);
  say('reply coming in: longest frame ms', await worst);
  say('reply coming in: window ms per piece', ((await work()).task - from.task) / 400);
  await app.evaluate(
    ({ BrowserWindow }, sessionId) =>
      BrowserWindow.getAllWindows()[0].webContents.send('stream', { sessionId, done: true }),
    sessionId,
  );
  await pause(500);

  // What each step of a task at work makes the app read again
  let cpu = await spent(app);
  const idle = await (async () => {
    await pause(1500);
    const after = await spent(app);
    return { main: (after.main - cpu.main) / 1500, window: (after.window - cpu.window) / 1500 };
  })();
  cpu = await spent(app);
  const began = Date.now();
  await app.evaluate(async ({ BrowserWindow }, sessionId) => {
    for (let i = 0; i < 20; i++) {
      BrowserWindow.getAllWindows()[0].webContents.send('changed', { topic: 'tasks', sessionId });
      await new Promise((next) => setTimeout(next, 75));
    }
  }, sessionId);
  await pause(400);
  const after = await spent(app);
  const passed = Date.now() - began;
  say('task change: main ms', ((after.main - cpu.main - idle.main * passed) * 1000) / 20);
  say('task change: window ms', ((after.window - cpu.window - idle.window * passed) * 1000) / 20);

  // Sessions and tabs
  const open = async (name: string) => {
    await page.getByLabel('대화 고르기').click();
    const option = page.getByRole('option', { name, exact: true });
    await option.waitFor();
    return until(
      page,
      () => option.click(),
      `[...document.querySelectorAll('.message')].at(-1)?.textContent.includes(${JSON.stringify(`${name} 마지막 말`)})`,
    );
  };
  const shorter = [];
  const longer = [];
  for (let i = 0; i < 3; i++) {
    shorter.push(await open(`대화 ${i + 3}`));
    longer.push(await open('긴 대화'));
  }
  say('open a session ms', median(shorter));
  say('open the long session ms', median(longer));
  say('elements on the page', await page.evaluate(() => document.querySelectorAll('*').length));
  const logs = [];
  const chats = [];
  for (let i = 0; i < 3; i++) {
    logs.push(
      await until(
        page,
        () => page.getByRole('tab', { name: '로그' }).click(),
        `document.querySelectorAll('.log-row').length > 0`,
      ),
    );
    if (i === 0) say('elements with the log open', await page.evaluate(() => document.querySelectorAll('*').length));
    chats.push(
      await until(
        page,
        () => page.getByRole('tab', { name: '대화' }).click(),
        `[...document.querySelectorAll('.message')].at(-1)?.getClientRects().length > 0`,
      ),
    );
  }
  say('open the log ms', median(logs));
  say('back to the chat ms', median(chats));
  say('memory MB', (await spent(app)).memory);
  await app.close();
});

test('the camp with nothing to do', async () => {
  const { db, project } = scratch();
  seed(db, project, { tasks: 2, others: 1 });
  const { app, page } = await start(db);
  // Everyone has walked in; they stroll as they like from then on, so one run differs from the next by a third
  await pause(9000);
  const work = await busy(page);
  const [cpu, from] = [await spent(app), await work()];
  // Asking for frames here would make the window draw every one of them, so nothing is asked of it meanwhile
  await pause(15_000);
  const [cpuAfter, after] = [await spent(app), await work()];
  say('camp: script ms a second', (after.script - from.script) / 15);
  say('camp: window CPU %', ((cpuAfter.window - cpu.window) / 15) * 100);
  say('camp: graphics CPU %', ((cpuAfter.gpu - cpu.gpu) / 15) * 100);
  say('camp: all CPU %', ((cpuAfter.all - cpu.all) / 15) * 100);
  say('memory MB, small record', cpuAfter.memory);
  await app.close();
});

// While something goes on: the slowest answer to a small call from the window, and the longest the main process was held
async function meanwhile(app: ElectronApplication, page: Page, run: () => Promise<unknown>) {
  await app.evaluate(() => {
    const held = { worst: 0, last: performance.now(), timer: undefined as NodeJS.Timeout | undefined };
    held.timer = setInterval(() => {
      const now = performance.now();
      held.worst = Math.max(held.worst, now - held.last - 2);
      held.last = now;
    }, 2);
    Object.assign(globalThis, { held });
  });
  await page.evaluate(() => {
    const asked = { on: true, worst: 0 };
    Object.assign(window, { asked });
    void (async () => {
      while (asked.on) {
        const from = performance.now();
        await (window as unknown as Probe).crew.call('last.read');
        asked.worst = Math.max(asked.worst, performance.now() - from);
        await new Promise((next) => setTimeout(next, 5));
      }
    })();
  });
  await run();
  return {
    answer: await page.evaluate(() => {
      const { asked } = window as unknown as { asked: { on: boolean; worst: number } };
      asked.on = false;
      return asked.worst;
    }),
    held: await app.evaluate(() => {
      const { held } = globalThis as unknown as { held: { worst: number; timer: NodeJS.Timeout } };
      clearInterval(held.timer);
      return held.worst;
    }),
  };
}

// A git that notes each start before it does as asked
function countGit(dir: string) {
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'git.log');
  const real = execFileSync('which', ['git']).toString().trim();
  fs.mkdirSync(bin);
  fs.writeFileSync(log, '');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  return {
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    starts: () => fs.readFileSync(log, 'utf8').length,
  };
}

test('a long session in a git project', async () => {
  test.skip(process.platform === 'win32', 'the counting git is a shell script');
  const { db, project } = scratch();
  seed(db, project);
  keepVersions(db, project);
  const git = countGit(path.dirname(db));
  const app = await launchApp(db, undefined, git.env);
  const page = await app.firstWindow();
  const files = page.getByRole('button', { name: /^업무 열기/ });
  await files.last().waitFor();
  await pause(2000);
  say('git project: git starts on opening', git.starts());
  const sessionId = await page.evaluate(
    async () => ((await (window as unknown as Probe).crew.call('last.read')) as { sessionId: number }).sessionId,
  );
  const [answers, holds, starts] = [[], [], []] as number[][];
  for (let i = 0; i < 5; i++) {
    const before = git.starts();
    const { answer, held } = await meanwhile(app, page, async () => {
      await app.evaluate(
        ({ BrowserWindow }, sessionId) =>
          BrowserWindow.getAllWindows()[0].webContents.send('changed', { topic: 'tasks', sessionId }),
        sessionId,
      );
      await pause(1000);
    });
    answers.push(answer);
    holds.push(held);
    starts.push(git.starts() - before);
  }
  say('git project: git starts per task change', median(starts));
  say('git project: slowest answer during one ms', median(answers));
  say('git project: main process held ms', median(holds));
  await app.close();
});

test('a task in a project of 20,000 files', async () => {
  const { db, project } = scratch();
  fillProject(project, 20_000);
  const pass = { structured: { summary: 'ok', body: '', points: [], files: [], checks: ['ok'], verdict: 'pass' } };
  const each = <T>(turn: (n: number) => T) => [1, 2].map(turn);
  const app = await launchApp(db, {
    리드: each((n) => [
      {
        call: { name: 'start_task', input: { original: 'o', title: `일 ${n}`, request: 'r', steps: CHANGE } },
        text: `시작 ${n}`,
      },
      { text: `끝 ${n}` },
    ]).flat(),
    // A command whose writes nobody can tell takes the whole project, as a member's test runs do
    '코드 작성': each((n) => ({
      tool: { name: 'Bash', input: { command: 'npm test' } },
      write: { file: 'src/login.tsx', text: `export const n = ${n};\n` },
      structured: { ...pass.structured, summary: 'done', verdict: undefined },
    })),
    '코드 검토': each(() => pass),
    시험: each(() => pass),
    표준: each(() => pass),
  });
  const page = await openProject(app, project);
  await pause(3000);
  for (const [n, name] of [
    [1, 'first'],
    [2, 'next'],
  ] as const) {
    const from = Date.now();
    const { answer, held } = await meanwhile(app, page, async () => {
      await page.getByLabel('메시지').fill('해줘');
      await page.keyboard.press('Enter');
      await page.getByText(`끝 ${n}`, { exact: true }).waitFor({ timeout: 60_000 });
    });
    say(`big project, ${name} task: ms`, Date.now() - from);
    say(`big project, ${name} task: slowest answer ms`, answer);
    say(`big project, ${name} task: main held ms`, held);
    await pause(3000);
  }
  await app.close();
});
