import { expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NAMES } from '../src/frontend/locale';

const ROOT = path.join(__dirname, '..');
const KEY_OF = Object.fromEntries(Object.entries(NAMES.roles).map(([key, role]) => [role, key]));

// macOS puts an app in the Dock as it starts, before any of its own code runs, unless its Info.plist says otherwise, so
// the tests run a copy of Electron whose plist does; Playwright's Electron looks where this variable points
if (process.platform === 'darwin') process.env.ELECTRON_OVERRIDE_DIST_PATH = unseenElectron();

function unseenElectron() {
  const electron = path.join(ROOT, 'node_modules', 'electron');
  const { version } = JSON.parse(fs.readFileSync(path.join(electron, 'package.json'), 'utf8')) as { version: string };
  const copy = path.join(electron, '..', '.cache', 'crew-unseen', version);
  if (fs.existsSync(copy)) return copy;
  // Made aside and moved in whole, so a copy cut short is never taken for a finished one; on APFS it takes no room
  const making = `${copy}.${process.pid}`;
  fs.cpSync(path.join(electron, 'dist'), making, {
    recursive: true,
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
  });
  const plist = path.join(making, 'Electron.app', 'Contents', 'Info.plist');
  execFileSync('plutil', ['-replace', 'LSUIElement', '-bool', 'true', plist]);
  fs.renameSync(making, copy);
  return copy;
}

// A scratch record and a scratch project folder per test, so the real app data is never touched
export function makeScratch(files: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-e2e-'));
  const project = path.join(dir, 'demo');
  fs.mkdirSync(project);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(project, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return { db: path.join(dir, 'crew.db'), project };
}

// A script makes the crew answer from it instead of Claude
export async function launchApp(
  db: string,
  script?: unknown,
  more: Record<string, string> = {},
  args: string[] = [],
): Promise<ElectronApplication> {
  const env = { ...process.env, CREW_DB: db, CREW_UNSEEN: '1', ...more } as Record<string, string>;
  if (script) {
    env.CREW_SCRIPT = path.join(path.dirname(db), 'script.json');
    // Scripts name members as the screen does; the app reads them by key
    const byKey = Object.fromEntries(
      Object.entries(script as Record<string, unknown>).map(([role, turns]) => [KEY_OF[role] ?? role, turns]),
    );
    fs.writeFileSync(env.CREW_SCRIPT, JSON.stringify(byKey));
  }
  // Set by editors that host Node in Electron; it would start Electron as plain Node
  delete env.ELECTRON_RUN_AS_NODE;
  // A first launch after a new package is slow, so the wait is long enough for the warm-up below
  // A profile of its own beside the record, or the tests would write into the real app's
  const profile = `--user-data-dir=${path.join(path.dirname(db), 'profile')}`;
  const app = await electron.launch({
    // The tests are written in Korean, whatever language the computer they run on speaks
    args: ['-r', path.join(__dirname, 'quiet.cjs'), ROOT, profile, '--lang=ko', ...OFFSCREEN, ...args],
    env,
    timeout: 120_000,
  });
  await app.firstWindow();
  // An unfocused test window would pop real notifications; they are kept for the tests to read instead
  await app.evaluate(({ Notification }) => {
    const shown: string[] = [];
    Object.assign(globalThis, { shown });
    Notification.prototype.show = function (this: Electron.Notification) {
      shown.push(this.body);
    };
  });
  return app;
}

// Chromium stops painting a window it thinks nobody can see, which would stall screenshots and animation
const OFFSCREEN = [
  '--disable-features=CalculateNativeWinOcclusion',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

// The native folder dialog cannot be clicked, so the test answers it from the main process
export async function answerFolderDialog(app: ElectronApplication, folder: string) {
  await app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog;
  }, folder);
}

export async function openProject(
  app: ElectronApplication,
  folder: string,
  words: { project: string; openMore: string } = { project: '프로젝트', openMore: '폴더 열기…' },
) {
  const page = await app.firstWindow();
  await answerFolderDialog(app, folder);
  await page.getByLabel(words.project).click();
  await page.getByRole('option', { name: words.openMore }).click();
  return page;
}

export const openTab = (page: Page, name: string) => page.getByRole('tab', { name }).click();

// Opens the list of every project and conversation, the last line of the project picker
export async function manage(page: Page) {
  await page.getByLabel('프로젝트', { exact: true }).click();
  await page.getByRole('option', { name: '프로젝트와 대화 관리' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

// Goes from a report to its task's window, where the files it changed are
export async function openReport(page: Page) {
  await page
    .getByRole('button', { name: /^업무 열기/ })
    .last()
    .click();
  return page.locator('.task-files');
}

// A task's line in the list on the left, which says how the task stands
export const taskRow = (page: Page, title: string) =>
  page.getByRole('button', { name: new RegExp(`^${title} 열기, `) });

// Opens a task's own window and gives the card at its top
export async function openTask(page: Page, title: string) {
  await taskRow(page, title).click();
  return page.getByRole('group', { name: `업무 ${title}`, exact: true });
}

// Run once before the tests: the first launch after a new package can take most of a minute on macOS while the system
// looks the new app over, which would time out whichever tests happen to start first
export default async function warmUp() {
  const app = await launchApp(makeScratch().db);
  await app.close();
}

// The steps 리드 gives for a code change that is reviewed and tested, for a scripted start_task
export const CHANGE = [
  { id: 'develop', member: 'coder', label: '코드 작성', does: 'x' },
  { id: 'review', member: 'reviewer', label: '코드 검토', does: 'x', checks: 'develop' },
  { id: 'test', member: 'tester', label: '시험', does: 'x', checks: 'develop' },
];
