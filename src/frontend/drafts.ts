import { useSyncExternalStore } from 'react';
import type { Image } from '../shared';
import type { Key } from './ko';

// Why something could not go or be added, kept as a key so it follows the window's language
export type Note = { key: Key; vars?: Record<string, string | number> };
export type Draft = { text: string; images: Image[]; note: Note | null };

const EMPTY: Draft = { text: '', images: [], note: null };
// What is typed and not sent yet, by session, for as long as the app is open
const drafts = new Map<number, Draft>();
const listeners = new Set<() => void>();

export const readDraft = (sessionId: number) => drafts.get(sessionId) ?? EMPTY;

export function writeDraft(sessionId: number, change: Partial<Draft>) {
  drafts.set(sessionId, { ...readDraft(sessionId), ...change });
  listeners.forEach((f) => f());
}

// A message that could not go comes back before whatever was typed since
export function giveBack(sessionId: number, text: string, images: Image[], note: Note) {
  const now = readDraft(sessionId);
  writeDraft(sessionId, {
    text: [text, now.text].filter(Boolean).join('\n\n'),
    images: [...images, ...now.images],
    note,
  });
}

export function useDraft(sessionId: number) {
  return useSyncExternalStore(
    (f) => (listeners.add(f), () => listeners.delete(f)),
    () => readDraft(sessionId),
  );
}
