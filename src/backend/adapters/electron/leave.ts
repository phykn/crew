import { app, powerMonitor } from 'electron';
import { UNSEEN, reveal, win } from './window';

// What a quit would cut off: how many tasks are at work, whether the interpreter is answering, and whether anyone works at all
export type Work = { tasks: number; answering: boolean; any: boolean };

// A window that has not taken the question up by then is not going to
const PATIENCE = 3000;

// The user has said yes, there is nothing to lose, or the system is going down
let leaving = false;
let unanswered: NodeJS.Timeout | undefined;

// The window shows the question, so the app now waits for its user
export const questionShown = () => clearTimeout(unanswered);

export function quitNow() {
  leaving = true;
  app.quit();
}

// A window that hangs or has crashed would not close either
function quitWithout() {
  leaving = true;
  win?.destroy();
  app.quit();
}

function ask({ tasks, answering }: Work) {
  if (!win || win.webContents.isCrashed()) return quitWithout();
  reveal();
  win.webContents.send('quit', { tasks, answering });
  clearTimeout(unanswered);
  unanswered = setTimeout(quitWithout, PATIENCE);
}

// Closing the window never ends work unasked: a Mac hides it and works on, and anywhere else, as on a real quit, the user
// is asked first. A window test closes the app whenever it likes, unless it is about this
export function holdWork(work: () => Work) {
  if (UNSEEN && process.env.CREW_ASK_QUIT !== '1') return;
  // A wiki the librarian keeps is taken up again at the next start, so it alone is not worth a question
  const lost = () => {
    const at = work();
    return at.tasks || at.answering ? at : null;
  };
  // The question would hold up a shutdown or a log-out, which may yet be called off by another app
  let calledOff: NodeJS.Timeout | undefined;
  const goingDown = () => {
    leaving = true;
    clearTimeout(calledOff);
    calledOff = setTimeout(() => (leaving = false), 60_000);
  };
  powerMonitor.on('shutdown', goingDown);
  win?.on('query-session-end', goingDown);
  win?.on('session-end', goingDown);
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, quitNow);

  app.on('before-quit', (e) => {
    const at = leaving ? null : lost();
    if (!at) return void (leaving = true);
    e.preventDefault();
    ask(at);
  });
  win?.on('close', (e) => {
    if (leaving) return;
    const mac = process.platform === 'darwin';
    const at = mac ? work().any : lost();
    if (!at) return;
    e.preventDefault();
    if (at !== true) return ask(at);
    // A full screen left hidden stays behind as a black one
    if (!win!.isFullScreen()) return win!.hide();
    win!.once('leave-full-screen', () => win!.hide());
    win!.setFullScreen(false);
  });
}
