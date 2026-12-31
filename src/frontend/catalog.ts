import { useSyncExternalStore } from 'react';
import { call } from './api';

export type Catalog = Awaited<ReturnType<typeof call<'connections.openCodeModels'>>>;

// Reading the models starts OpenCode, for minutes the first time, so one reading is kept while the window is open, also
// one still under way when the user looks at another tab
let reading: Promise<Catalog> | null = null;
let kept: Extract<Catalog, { ok: true }> | null = null;
const listeners = new Set<() => void>();

export const keptModels = () => kept;
export const readingModels = () => !!reading;

function keep(next: typeof kept) {
  kept = next;
  listeners.forEach((f) => f());
}

export function readModels() {
  const now = (reading ??= call('connections.openCodeModels').catch(
    (): Catalog => ({ ok: false, error: { code: 'connect.opencodeFailed' } }),
  ));
  // A failure is read again the next time
  void now.then((got) => {
    if (reading !== now) return;
    if (got.ok) keep(got);
    else reading = null;
  });
  return now;
}

export function forgetModels() {
  reading = null;
  keep(null);
}

export const useModels = () =>
  useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), keptModels)?.models ?? null;
