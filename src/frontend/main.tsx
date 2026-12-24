import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Gallery } from './Gallery';
import './tokens.css';
import './styles.css';
import { call } from './api';
import { menuWords, names } from './locale';
import { setLang, t } from './lang';
import { readFirst } from './workspace';
import { TitleBar } from './components/TitleBar';
import { Empty } from './ui/Empty';

// Making the menu holds the main process up, so its words go once the window has what it waits for
const sendWords = () => void call('window.words', menuWords());

// The language is in place before anything shows, so no screen opens in the other one, and the names it gives before the crew
void (async () => {
  // Asked for now, so the pixel faces are there by the time there is something to draw
  void document.fonts.load('15px Galmuri14');
  void document.fonts.load('12px Galmuri11');
  setLang(await call('lang.read'));
  const root = createRoot(document.getElementById('root')!);
  // The user's login shell can take seconds, and an empty window would look broken for as long
  const slow = setTimeout(() => (root.render(<Opening />), sendWords()), 300);
  try {
    await call('crew.names', names());
  } catch (err) {
    clearTimeout(slow);
    sendWords();
    return root.render(<Opening failed={err instanceof Error ? err.message : String(err)} />);
  }
  // Set only by the main process when started with CREW_GALLERY=1
  const gallery = location.hash === '#gallery';
  const view = await call('view.read').catch(() => ({}));
  // A record that cannot be read still gets a window, empty, rather than none at all
  const first = gallery ? null : await readFirst().catch((err) => (console.error(err), null));
  clearTimeout(slow);
  root.render(gallery ? <Gallery /> : <App first={first} view={view} />);
  sendWords();
})();

// What shows until the crew is there, and why it never will be when it could not start
function Opening({ failed }: { failed?: string }) {
  return (
    <div className="app">
      <TitleBar />
      <main className="opening">
        <Empty>{failed ? t('app.failed', { why: failed }) : t('app.opening')}</Empty>
      </main>
    </div>
  );
}
