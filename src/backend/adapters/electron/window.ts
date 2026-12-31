import { app, BrowserWindow, powerSaveBlocker, protocol, screen } from 'electron';
import path from 'node:path';
import type { Feed } from '../../app/ports';
import type { Store } from '../sqlite/store';
import { IMAGE_SCHEME, type Command } from '../../../shared';
import { Place, SIZE, placeOn } from './place';

export let win: BrowserWindow | null = null;

// Window tests run the app beside the user's own work, so its window is clear, lets clicks through, and takes no focus
export const UNSEEN = process.env.CREW_UNSEEN === '1';

// Called before the app is ready: macOS brings a regular app to the front as it starts, and an accessory never
export function stayUnseen() {
  if (UNSEEN && process.platform === 'darwin') app.setActivationPolicy('accessory');
}

// The window as the user left it, checked against the displays there are now; a window under test is always the same size
function lastPlace(store: Store): Partial<Place> {
  if (UNSEEN) return SIZE;
  const saved = Place.safeParse(JSON.parse(store.readSetting('window') ?? 'null'));
  const main = screen.getPrimaryDisplay();
  const others = screen.getAllDisplays().filter((d) => d.id !== main.id);
  return placeOn(
    saved.success ? saved.data : null,
    [main, ...others].map((d) => d.workArea),
  );
}

// Where the window is goes into the record once it rests there, and as it closes
function keepPlace(w: BrowserWindow, store: Store) {
  let resting: NodeJS.Timeout | undefined;
  const save = () => {
    clearTimeout(resting);
    store.writeSetting('window', JSON.stringify({ ...w.getNormalBounds(), maximized: w.isMaximized() }));
  };
  const rest = () => {
    clearTimeout(resting);
    resting = setTimeout(save, 500);
  };
  w.on('move', rest);
  w.on('resize', rest);
  w.on('close', save);
}

// The menu's commands act in the window, so it comes back first
export function sendCommand(command: Command) {
  reveal();
  win?.webContents.send('command', command);
}

// Brings the window back from behind others, from the Dock, or from being hidden
export function reveal() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  if (UNSEEN) return win.showInactive();
  win.show();
  win.focus();
}

export function createWindow(store: Store) {
  const { maximized, ...box } = lastPlace(store);
  win = new BrowserWindow({
    // Clear rather than off the screen: macOS moves a window that opens past every display back onto one
    ...(UNSEEN && { opacity: 0, show: false, focusable: false, skipTaskbar: true, hiddenInMissionControl: true }),
    ...box,
    // Narrow enough for the stacked layout, where the chat goes under the camp
    minWidth: 420,
    minHeight: 640,
    backgroundColor: '#14131a',
    title: 'crew',
    // The title bar is drawn by the window itself, like the concept image; the OS keeps only its buttons
    titleBarStyle: 'hidden',
    // --surface-frame and --text-heading from tokens.css; the main process cannot read CSS
    titleBarOverlay: { color: '#f1e7d5', symbolColor: '#4a2f1a', height: 46 },
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  if (UNSEEN) {
    win.setIgnoreMouseEvents(true);
    win.showInactive();
  } else keepPlace(win, store);
  if (maximized) win.maximize();
  // The menu's keys work without the bar, which the drawn title bar has no place for
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false);
  win.on('focus', () => win?.flashFrame(false));
  win.on('closed', () => (win = null));
  // A file dropped anywhere but the chat input would otherwise replace the app with that file
  // Loading itself again is let through: Vite asks for it while the page is first read, and a refusal there leaves it dead
  win.webContents.on('will-navigate', (e) => {
    if (e.url !== win?.webContents.getURL()) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // The parts gallery opens only when started for it; the window has no way to get there itself
  const hash = process.env.CREW_GALLERY === '1' ? 'gallery' : '';
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) win.loadURL(`${MAIN_WINDOW_VITE_DEV_SERVER_URL}${hash && `#${hash}`}`);
  else win.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`), { hash });
}

// A sleeping computer would cut off the crew mid-step; the screen may still turn off
let awake: number | null = null;
function keepAwake(busy: boolean) {
  if (busy && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  if (!busy && awake !== null) {
    powerSaveBlocker.stop(awake);
    awake = null;
  }
}

// Registered before the app is ready, as Electron requires, so sent pictures load like files and are cached
export function registerImageScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true } }]);
}

export function serveImages(store: Store) {
  // A sent picture never changes, so the window may keep it as long as it likes
  protocol.handle(IMAGE_SCHEME, (req) => {
    const [, messageId, n] = new URL(req.url).pathname.split('/').map(Number);
    const image = store.readImage(messageId, n);
    if (!image) return new Response(null, { status: 404 });
    return new Response(Buffer.from(image.data, 'base64'), {
      headers: { 'content-type': image.mediaType, 'cache-control': 'max-age=31536000, immutable' },
    });
  });
}

// How many cards wait for the user shows on the Dock icon, and a new one flashes the taskbar button until it is seen
let waiting = 0;
function showWaiting(cards: number) {
  if (cards === waiting) return;
  app.setBadgeCount(cards);
  if (process.platform === 'win32') win?.flashFrame(cards > waiting && !win.isFocused());
  waiting = cards;
}

// Where the app's feeds go: the sleep blocker, or the window, which words a notification and hands it back to show
export const toWindow =
  (store: Store): Feed =>
  (channel, payload) => {
    if (channel === 'busy') return keepAwake(payload as boolean);
    if (channel === 'notify') {
      // A notification is named after its session, which may be in a project the window does not show
      const session = store.readSession((payload as { sessionId: number }).sessionId);
      return win?.webContents.send(channel, { ...(payload as object), session, project: store.projectOf(session.id) });
    }
    win?.webContents.send(channel, payload);
    // Cards come and go with messages, and with the session or the project that held them
    if (channel === 'changed' && ['messages', 'sessions', 'projects'].includes((payload as { topic: string }).topic))
      showWaiting(store.listWaiting().length);
  };
