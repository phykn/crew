import { z } from 'zod';
import type { TaskStatus } from './backend/domain/records';

// How calls outside the guard's plain allow are handled: asked on a card, allowed at once, or not checked at all
export const MODES = ['manual', 'auto', 'bypass'] as const;
export type Mode = (typeof MODES)[number];

// A picture the user attaches to a message, kept as base64 the way Claude takes it
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type Image = { mediaType: (typeof IMAGE_TYPES)[number]; data: string };
// A sent picture's address; the window loads it only when shown, so the message list stays small
export const IMAGE_SCHEME = 'crew-image';
// The send time keeps the address unique: a deleted message's id can be given again, and the window caches by address
export const imageUrl = (messageId: number, n: number, sentAt: string) =>
  `${IMAGE_SCHEME}://message/${messageId}/${n}?at=${encodeURIComponent(sentAt)}`;

// The longest message the window sends, long enough for a pasted log
export const MAX_MESSAGE = 100_000;

export const MODELS = ['haiku', 'sonnet', 'opus'] as const;
export const OLLAMA_URL = 'http://127.0.0.1:11434';

// The shipped crew in legend order, each with the model it starts on
export const MEMBERS: Record<string, { model: (typeof MODELS)[number] }> = {
  interpreter: { model: 'sonnet' },
  conductor: { model: 'opus' },
  researcher: { model: 'sonnet' },
  coder: { model: 'sonnet' },
  writer: { model: 'sonnet' },
  reviewer: { model: 'opus' },
  proofreader: { model: 'sonnet' },
  tester: { model: 'haiku' },
  images: { model: 'sonnet' },
  librarian: { model: 'sonnet' },
};
// The names the window shows, handed over at start: members' roles and starting nicknames, workflows', and approval modes'
export const Names = z.object({
  roles: z.record(z.string(), z.string()),
  nicknames: z.record(z.string(), z.string()),
  workflows: z.record(z.string(), z.object({ label: z.string(), steps: z.record(z.string(), z.string()) })),
  modes: z.record(z.string(), z.string()),
});
export type Names = z.infer<typeof Names>;
// What the menu asks of the window: a screen to show, in the order the list on the left has them, or something to do there
export const TABS = ['chat', 'crew', 'log', 'memory', 'workflow', 'connect'] as const;
export type Tab = (typeof TABS)[number];
export const COMMANDS = [...TABS, 'newSession', 'openFolder', 'sessions', 'message'] as const;
export type Command = (typeof COMMANDS)[number];
// The words of the app's menu, which the window hands over as it does the names
export const MenuWords = z.record(
  z.enum([
    ...COMMANDS,
    'about',
    'services',
    'hide',
    'hideOthers',
    'unhide',
    'quit',
    'file',
    'close',
    'edit',
    'undo',
    'redo',
    'cut',
    'copy',
    'paste',
    'selectAll',
    'view',
    'resetZoom',
    'zoomIn',
    'zoomOut',
    'fullScreen',
    'window',
    'minimize',
    'zoom',
    'front',
    'help',
    'site',
  ]),
  z.string(),
);
export type MenuWords = z.infer<typeof MenuWords>;
// How the user left the window's own parts: the task board's share of it, beside the panel and over it, and whether the crew's list is open
export const View = z.object({
  board: z.number().min(0).max(100).optional(),
  boardStacked: z.number().min(0).max(100).optional(),
  legend: z.boolean().optional(),
});
export type View = z.infer<typeof View>;
// Something the screen words in the user's language: what happened, as a code, with the values it needs
export type Say = { code: string; [arg: string]: unknown };
// Each diff line's number in the file before and after the change; null on the side it is not on
export function lineNumbers(lines: { kind: 'add' | 'del' | 'same' | 'hunk'; text: string }[]) {
  let before = 1;
  let after = 1;
  return lines.map(({ kind, text }) => {
    if (kind === 'hunk') {
      const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(text);
      before = Number(at?.[1] ?? 1);
      after = Number(at?.[2] ?? 1);
      return { before: null, after: null };
    }
    return { before: kind === 'add' ? null : before++, after: kind === 'del' ? null : after++ };
  });
}
// A copy's key is its original's key with the task and step after a dash
export const baseKey = (key: string) => key.split('-')[0];

// A task in these states is being driven: it can be stopped, and what is added to it joins without a new drive
export const ACTIVE: readonly TaskStatus[] = ['queued', 'running', 'reviewing', 'fixing', 'waiting'];

// The kind of a task whose steps the lead chose itself, rather than a saved workflow
export const LED = 'led';
