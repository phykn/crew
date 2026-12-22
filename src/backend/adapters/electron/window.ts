import { app, BrowserWindow, powerSaveBlocker, protocol } from 'electron';
import path from 'node:path';
import type { Feed } from '../../app/ports';
import type { Store } from '../sqlite/store';
import { IMAGE_SCHEME } from '../../../shared';

export let win: BrowserWindow | null = null;

// Window tests run the app beside the user's own work, so it opens off the screen and takes no focus
const UNSEEN = process.env.CREW_UNSEEN === '1';

// Called before the app is ready: macOS brings a regular app to the front as it starts, and an accessory never
export function stayUnseen() {
  if (UNSEEN && process.platform === 'darwin') app.setActivationPolicy('accessory');
}

export function createWindow() {
  win = new BrowserWindow({
    ...(UNSEEN && { x: -32000, y: -32000, show: false, skipTaskbar: true }),
    width: 1600,
    height: 900,
    // Narrow enough for the stacked layout, where the chat goes under the camp
    minWidth: 420,
    minHeight: 640,
    backgroundColor: '#14131a',
    title: 'crew',
    // The title bar is drawn by the window itself, like the concept image; the OS keeps only its buttons
    titleBarStyle: 'hidden',
    // --surface-frame and --text-heading from tokens.css; the main process cannot read CSS
    titleBarOverlay: { color: '#fbe7bd', symbolColor: '#5c3213', height: 46 },
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  if (UNSEEN) win.showInactive();
  win.on('closed', () => (win = null));
  // A file dropped anywhere but the chat input would otherwise replace the app with that file
  win.webContents.on('will-navigate', (e) => e.preventDefault());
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

// Where the app's feeds go: the sleep blocker, or the window, which words a notification and hands it back to show
export const toWindow: Feed = (channel, payload) => {
  if (channel === 'busy') keepAwake(payload as boolean);
  else win?.webContents.send(channel, payload);
};
