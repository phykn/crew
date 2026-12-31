import type { Command } from '../shared';

// The key of each menu command, beside the one that does the same by the mouse; the menu itself is in menu.ts
const KEYS: Record<Command, string> = {
  chat: '1',
  crew: '2',
  log: '3',
  memory: '4',
  workflow: '5',
  connect: '6',
  newSession: 'N',
  openFolder: 'O',
  sessions: 'K',
  message: 'L',
};

export const keyOf = (command: Command) =>
  navigator.platform.startsWith('Mac') ? `⌘${KEYS[command]}` : `Ctrl+${KEYS[command]}`;
// What a tooltip says: the name of the thing, and the key that reaches it
export const withKey = (name: string, command: Command) => `${name} (${keyOf(command)})`;
