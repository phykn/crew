import { app, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import type { Command, MenuWords } from '../../../shared';

const HOME = 'https://github.com/phykn/crew';
const MAC = process.platform === 'darwin';

// The app's menu, worded by the window; until it has, only what the system words itself is there. On Windows and Linux
// no menu shows, and its keys work all the same
export function setMenu(words: MenuWords | null, run: (command: Command) => void) {
  const own = (id: Command, key: string): MenuItemConstructorOptions[] =>
    words ? [{ id, label: words[id], accelerator: `CmdOrCtrl+${key}`, click: () => run(id) }] : [];
  const role = (role: MenuItemConstructorOptions['role'], word: keyof MenuWords): MenuItemConstructorOptions => ({
    role,
    ...(words && { label: words[word] }),
  });
  const line: MenuItemConstructorOptions = { type: 'separator' };
  const menu = (word: keyof MenuWords, submenu: MenuItemConstructorOptions[]): MenuItemConstructorOptions => ({
    id: word,
    label: words?.[word] ?? '',
    submenu,
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(MAC
        ? [
            {
              label: app.name,
              submenu: [
                role('about', 'about'),
                line,
                role('services', 'services'),
                line,
                role('hide', 'hide'),
                role('hideOthers', 'hideOthers'),
                role('unhide', 'unhide'),
                line,
                role('quit', 'quit'),
              ],
            },
          ]
        : []),
      menu('file', [
        ...own('newSession', 'N'),
        ...own('openFolder', 'O'),
        line,
        role('close', 'close'),
        ...(MAC ? [] : [role('quit', 'quit')]),
      ]),
      // Copy, paste, and undo work on a Mac only through these
      menu('edit', [
        role('undo', 'undo'),
        role('redo', 'redo'),
        line,
        role('cut', 'cut'),
        role('copy', 'copy'),
        role('paste', 'paste'),
        role('selectAll', 'selectAll'),
      ]),
      menu('view', [
        ...own('chat', '1'),
        ...own('log', '2'),
        ...own('memory', '3'),
        ...own('connect', '4'),
        ...own('crew', '5'),
        ...own('workflow', '6'),
        line,
        ...own('sessions', 'K'),
        ...own('message', 'L'),
        line,
        role('resetZoom', 'resetZoom'),
        role('zoomIn', 'zoomIn'),
        // The plus is on the same key as the equals sign, and nobody holds Shift for it
        { ...role('zoomIn', 'zoomIn'), accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true },
        role('zoomOut', 'zoomOut'),
        line,
        role('togglefullscreen', 'fullScreen'),
        // A reload would drop everything typed and not yet sent
        ...(app.isPackaged ? [] : [line, { role: 'reload' as const }, { role: 'toggleDevTools' as const }]),
      ]),
      {
        ...menu('window', [
          role('minimize', 'minimize'),
          ...(MAC ? [role('zoom', 'zoom'), line, role('front', 'front')] : []),
        ]),
        role: 'window',
      },
      {
        ...menu('help', words ? [{ id: 'site', label: words.site, click: () => void shell.openExternal(HOME) }] : []),
        role: 'help',
      },
    ]),
  );
}
