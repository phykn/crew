// Starts the packaged app from a folder of its own, where the project's node_modules cannot answer for something the
// package left out, and checks that the window opens and that the Claude SDK and both programs it carries run
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const mac = process.platform === 'darwin';
// The package just made, or the one named, such as a downloaded release
const packaged = path.resolve(
  process.argv[2] ?? path.join(import.meta.dirname, '..', 'build', mac ? `crew-darwin-${process.arch}/crew.app` : '.'),
);
const away = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-package-'));
const app = path.join(away, mac ? 'crew.app' : 'crew');
const exe = path.join(app, mac ? 'Contents/MacOS/crew' : 'crew.exe');
const resources = path.join(app, mac ? 'Contents/Resources' : 'resources');

fs.cpSync(packaged, app, {
  recursive: true,
  verbatimSymlinks: true,
  mode: fs.constants.COPYFILE_FICLONE,
});
if (mac) {
  // Out of the Dock and unable to take the focus from whoever is at the computer; the change needs a new signature
  execFileSync('plutil', ['-replace', 'LSUIElement', '-bool', 'true', path.join(app, 'Contents', 'Info.plist')]);
  execFileSync('codesign', ['--force', '--sign', '-', app], { stdio: 'pipe' });
}

const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
const port = await freePort();
const running = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${path.join(away, 'profile')}`], {
  env: { ...env, CREW_DB: path.join(away, 'crew.db'), CREW_UNSEEN: '1' },
  stdio: 'ignore',
});
let failed = 1;
try {
  const page = await window(port);
  await page.waitForSelector('.panel', { timeout: 30_000 });
  console.log('window: open');
  const account = await page.evaluate(() => window.crew.call('connections.check', { id: 'claude-subscription' }));
  // A computer with no Claude login, such as GitHub's, still answers that, which only a running Claude Code can say
  if (!account.ok && account.error.code !== 'account.noLogin') throw new Error(JSON.stringify(account.error));
  console.log(`Claude Code: ${account.ok ? 'logged in' : 'runs, no login here'}`);
  const opencode = path.join(resources, 'opencode', mac ? 'opencode' : 'opencode.exe');
  console.log(`OpenCode: ${execFileSync(opencode, ['--version']).toString().trim()}`);
  failed = 0;
} catch (err) {
  console.error(`The packaged app is not complete: ${err.message}`);
} finally {
  const gone = new Promise((done) => running.once('exit', done));
  if (running.exitCode === null && running.kill()) await gone;
  // Windows lets go of a closed program's files a moment later
  fs.rmSync(away, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
}
process.exit(failed);

function freePort() {
  return new Promise((done) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

// macOS looks over a new app before it starts, so the window may take a minute to come
async function window(port) {
  for (const until = Date.now() + 120_000; ; ) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      const page = browser.contexts()[0].pages()[0];
      if (page) return page;
    } catch (err) {
      if (running.exitCode !== null) throw new Error(`the app ended at start with ${running.exitCode}`);
      if (Date.now() > until) throw err;
    }
    await new Promise((wait) => setTimeout(wait, 300));
  }
}
