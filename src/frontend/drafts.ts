import { useSyncExternalStore } from 'react';
import type { Image } from '../shared';
import type { Key } from './ko';

// Why something could not go or be added, kept as a key so it follows the window's language
export type Note = { key: Key; vars?: Record<string, string | number> };
export type Draft = { text: string; images: Image[]; note: Note | null };

const EMPTY: Draft = { text: '', images: [], note: null };
// A session, or a task's own window
export type Place = number | `task-${number}`;
// What is typed and not sent yet, by place, for as long as the app is open
const drafts = new Map<Place, Draft>();
const listeners = new Set<() => void>();

export const readDraft = (place: Place) => drafts.get(place) ?? EMPTY;

export function writeDraft(place: Place, change: Partial<Draft>) {
  drafts.set(place, { ...readDraft(place), ...change });
  listeners.forEach((f) => f());
}

// A message that could not go comes back before whatever was typed since
export function giveBack(place: Place, text: string, images: Image[], note: Note) {
  const now = readDraft(place);
  writeDraft(place, {
    text: [text, now.text].filter(Boolean).join('\n\n'),
    images: [...images, ...now.images],
    note,
  });
}

export function useDraft(place: Place) {
  return useSyncExternalStore(
    (f) => (listeners.add(f), () => listeners.delete(f)),
    () => readDraft(place),
  );
}
