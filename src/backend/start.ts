import { app, shell } from 'electron';
import path from 'node:path';
import { Store } from './adapters/sqlite/store';
import { wire } from './wire';
import { loadCrew, loadUserKit } from './adapters/files/crew';
import { loginEnv, withLoginEnv } from './adapters/files/env';
import { loadSdk } from './adapters/claude/agent';
import { scriptSdk } from './adapters/claude/script';
import { createHandlers, registerHandlers, windowHandlers } from './adapters/electron/ipc';
import { holdWork } from './adapters/electron/leave';
import { setMenu } from './adapters/electron/menu';
import { SafeSecrets } from './adapters/electron/secrets';
import {
  createWindow,
  registerImageScheme,
  reveal,
  sendCommand,
  serveImages,
  stayUnseen,
  toWindow,
  win,
} from './adapters/electron/window';

// Puts the app together: the record, the crew, the SDK, and the window, handed to the adapters and use cases
export function start(dbFile: string, crewDir: string, script: string | undefined) {
  // Before anything that takes time, or a test's app takes the focus meanwhile
  stayUnseen();
  // Windows starts a new copy on every launch, which would mark the running one's tasks stopped; tests name their own record
  if (!process.env.CREW_DB && !app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', reveal);
  // The Dock icon brings back a window hidden while the crew works
  app.on('activate', reveal);
  // The user's servers and keys rely on the login shell, which can take seconds: it is asked first, and the window does not wait
  const login =
    app.isPackaged && process.platform !== 'win32'
      ? loginEnv(process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh'))
      : Promise.resolve({});
  registerImageScheme();
  app.whenReady().then(() => {
    if (process.platform === 'win32') showNotifications();
    const store = new Store(dbFile);
    serveImages(store);
    const chat = login.then((env) => {
      withLoginEnv(process.env, env);
      return open(store, dbFile, crewDir, script);
    });
    registerHandlers(
      windowHandlers(store, () => win),
      chat.then((c) => createHandlers(c, () => win)),
    );
    setMenu(null, sendCommand);
    createWindow(store);
    void chat.then(({ tasks, runs }) =>
      holdWork(() => ({
        tasks: tasks.driving.size,
        answering: [...runs.active].some((r) => r.secretary),
        any: tasks.driving.size + runs.active.size > 0,
      })),
    );
  });
  app.on('window-all-closed', () => app.quit());
}

// The crew, its use cases, and what the last start left, all of which need the user's environment
function open(store: Store, dbFile: string, crewDir: string, script: string | undefined) {
  const crew = loadCrew(crewDir, loadUserKit());
  const paths = {
    output: path.join(path.dirname(dbFile), 'output'),
    protected: [dbFile, `${dbFile}-wal`, `${dbFile}-shm`, crewDir],
  };
  const scripted = script ? scriptSdk(script) : null;
  const sdk = scripted ? async () => scripted : loadSdk;
  const chat = wire({ records: store, secrets: new SafeSecrets(store), sdk, crew, emit: toWindow(store), paths });
  // A definition added since the last start joins every project it is missing from
  for (const p of store.listProjects()) {
    chat.members.seed(p.id);
    // A folder deleted outside the app stays deleted
    if (p.missing) continue;
    chat.wiki.prepare(p.id);
    void chat.librarian.catchUp(p.id);
  }
  store.recoverInterrupted();
  return chat;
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
