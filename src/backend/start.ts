import { app, shell } from 'electron';
import path from 'node:path';
import { Store } from './adapters/sqlite/store';
import { wire } from './wire';
import { loadCrew, loadUserKit } from './adapters/files/crew';
import { loginEnv, withLoginEnv } from './adapters/files/env';
import { loadSdk } from './adapters/claude/agent';
import { scriptSdk } from './adapters/claude/script';
import { createHandlers, registerHandlers } from './adapters/electron/ipc';
import { SafeSecrets } from './adapters/electron/secrets';
import { createWindow, registerImageScheme, serveImages, stayUnseen, toWindow, win } from './adapters/electron/window';

// Puts the app together: the record, the crew, the SDK, and the window, handed to the adapters and use cases
export function start(dbFile: string, crewDir: string, script: string | undefined) {
  // Windows starts a new copy on every launch, which would mark the running one's tasks stopped; tests name their own record
  if (!process.env.CREW_DB && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  if (app.isPackaged && process.platform !== 'win32')
    withLoginEnv(process.env, loginEnv(process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh')));
  stayUnseen();
  registerImageScheme();
  app.whenReady().then(() => {
    if (process.platform === 'win32') showNotifications();
    const store = new Store(dbFile);
    serveImages(store);
    const crew = loadCrew(crewDir, loadUserKit());
    const paths = {
      output: path.join(path.dirname(dbFile), 'output'),
      protected: [dbFile, `${dbFile}-wal`, `${dbFile}-shm`, crewDir],
    };
    const scripted = script ? scriptSdk(script) : null;
    const sdk = scripted ? async () => scripted : loadSdk;
    const chat = wire({ records: store, secrets: new SafeSecrets(store), sdk, crew, emit: toWindow, paths });
    // A definition added since the last start joins every project it is missing from
    for (const p of store.listProjects()) {
      chat.members.seed(p.id);
      // A folder deleted outside the app stays deleted
      if (p.missing) continue;
      chat.wiki.prepare(p.id);
      void chat.librarian.catchUp(p.id);
    }
    store.recoverInterrupted();
    registerHandlers(createHandlers(chat, () => win));
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}

const APP_ID = 'com.phykn.crew';

// Windows shows an app's notifications only under an app id that a Start menu shortcut carries, and the app is run
// from its folder rather than installed, so it makes that shortcut itself
function showNotifications() {
  app.setAppUserModelId(APP_ID);
  if (!app.isPackaged) return;
  const link = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'crew.lnk');
  const current = (() => {
    try {
      return shell.readShortcutLink(link);
    } catch {
      return null;
    }
  })();
  if (current?.target === process.execPath && current.appUserModelId === APP_ID) return;
  shell.writeShortcutLink(link, current ? 'replace' : 'create', { target: process.execPath, appUserModelId: APP_ID });
}
