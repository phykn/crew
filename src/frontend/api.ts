import type { z } from 'zod';
import type { Handlers } from '../backend/adapters/electron/ipc';
import type { Act } from '../backend/domain/activity';
import type { Project, Session } from '../backend/domain/records';
import type { Channel } from '../preload';
import type { Command, Say } from '../shared';

declare global {
  interface Window {
    crew: {
      call: (name: string, args?: unknown) => Promise<unknown>;
      on: (channel: Channel, fn: (payload: unknown) => void) => () => void;
    };
  }
}

// What a call takes, as its schema reads it before parsing
export type Args<K extends keyof Handlers> = z.input<Handlers[K]['args']>;
type Result<K extends keyof Handlers> = Awaited<ReturnType<Handlers[K]['run']>>;

// Typed from the main process's own handlers, so a renamed call fails to compile here
export function call<K extends keyof Handlers>(
  name: K,
  ...args: Args<K> extends undefined ? [] : [Args<K>]
): Promise<Result<K>> {
  return window.crew.call(name, args[0]) as Promise<Result<K>>;
}

type StreamEvent = { sessionId: number; delta?: string; done?: boolean };

// A change to messages or tasks names its session; a listener given its own session skips the others'
export function onChanged(fn: (topic: string) => void, sessionId?: number) {
  return window.crew.on('changed', (p) => {
    const c = p as { topic: string; sessionId?: number };
    if (sessionId === undefined || c.sessionId === undefined || c.sessionId === sessionId) fn(c.topic);
  });
}

// Reads now and again on each change `on` picks; a reply that lands after the screen moved on is dropped, so it never shows another session's or project's data
// One step of a task changes several things at once, so changes that come while a read is under way share the next one
export function follow<T>(
  read: () => Promise<T>,
  use: (v: T) => void,
  on: (topic: string) => boolean,
  sessionId?: number,
) {
  let live = true;
  let reading = false;
  let again = false;
  const load = async () => {
    if (reading) return void (again = true);
    reading = true;
    do {
      again = false;
      try {
        const v = await read();
        if (live) use(v);
      } catch (err) {
        // The screen keeps what it had, and the next change reads again
        console.error(err);
      }
    } while (live && again);
    reading = false;
  };
  void load();
  const off = onChanged((t) => on(t) && void load(), sessionId);
  return () => {
    live = false;
    off();
  };
}

// 통역 opening a screen, the way a click would, or a notification the session it is about
type Navigate =
  | { sessionId: number; view: 'log' | 'wiki' | 'workflow'; taskId?: number; kind?: string }
  | { view: 'chat'; project: Project; session: Session; questionId?: number };

export function onNavigate(fn: (ev: Navigate) => void) {
  return window.crew.on('navigate', (p) => fn(p as Navigate));
}

// An answer that came or a card that was put up, in whichever session
type News = { project: Project; session: Session; questionId?: number; text?: string; say?: Say | null };

export function onNotify(fn: (ev: News) => void) {
  return window.crew.on('notify', (p) => fn(p as News));
}

// The user picked it in the app's menu, or pressed its key
export function onCommand(fn: (command: Command) => void) {
  return window.crew.on('command', (p) => fn(p as Command));
}

// The user quits while the crew is at work
export type Leaving = { tasks: number; answering: boolean };

export function onQuit(fn: (ev: Leaving) => void) {
  return window.crew.on('quit', (p) => fn(p as Leaving));
}

export function onStream(fn: (ev: StreamEvent) => void) {
  return window.crew.on('stream', (p) => fn(p as StreamEvent));
}

// What a member is doing this moment; taskId is null for 통역 answering and other work outside a task
export type Activity = { sessionId: number; taskId: number | null; memberId: number; act: Act };

export function onActivity(fn: (ev: Activity) => void) {
  return window.crew.on('activity', (p) => fn(p as Activity));
}
