import type { Say } from '../../shared';
import type { AgentEngine } from './providers';
import type { RunOutput } from './records';

// What stood in a run's way, where the service said it plainly enough to tell: no login, a key it refuses, nothing left
// to pay with, or a service that is busy or in trouble for now
export type Cause = 'login' | 'key' | 'billing' | 'overloaded';

const CODES: Record<Cause, string> = {
  login: 'chat.noLogin',
  key: 'chat.badKey',
  billing: 'chat.billing',
  overloaded: 'chat.overloaded',
};

// The cause an HTTP status names; a plain error of the request's own names none
export function causeOf(status: number | null | undefined, keyed: boolean): Cause | undefined {
  if (status === 401) return keyed ? 'key' : 'login';
  if (status === 402) return 'billing';
  if (status === 429 || (status && status >= 500)) return 'overloaded';
  return undefined;
}

// Why a run gave no answer, as a code the window words
export function failure(out: Pick<RunOutput, 'status' | 'error' | 'cause' | 'until' | 'engine'>): Say {
  if (out.status === 'stopped') return { code: 'chat.stopped' };
  if (out.status === 'limit') return { code: 'chat.limit', until: out.until ?? null };
  if (out.cause) return { code: CODES[out.cause], engine: out.engine ?? null };
  return { code: 'chat.error', error: out.error ?? null };
}

// Trying again changes nothing until the user acts or the limit lifts, so a task waits for that instead of failing
export const pauses = (why: Say) => ['chat.limit', 'chat.noLogin', 'chat.badKey', 'chat.billing'].includes(why.code);

// The same for the crew to read, in a report or a peer's answer
export function failureText(why: Say) {
  const engine: AgentEngine = why.engine === 'opencode' ? 'opencode' : 'claude';
  if (why.code === 'chat.limit') return `the model usage limit was reached${untilText(why.until)}`;
  if (why.code === 'chat.noLogin' || why.code === 'chat.badKey')
    return engine === 'opencode'
      ? "OpenCode's model provider refused its login or key"
      : why.code === 'chat.noLogin'
        ? 'there is no working Claude login on this computer'
        : 'the saved API key was refused';
  if (why.code === 'chat.billing') return 'the account has no credit left or its payment failed';
  if (why.code === 'chat.overloaded') return 'the model service was overloaded or in trouble';
  if (why.code === 'chat.stopped') return 'it was stopped';
  return String(why.error ?? 'unknown error');
}

function untilText(until: unknown) {
  // Swedish writes the user's local time the way a log does, 2026-01-31 15:00
  return typeof until === 'number'
    ? `; it resets at ${new Date(until).toLocaleString('sv', { dateStyle: 'short', timeStyle: 'short' })}`
    : '';
}
