import type { Image } from '../../../shared';
import type { OpenCodeModel } from '../../domain/providers';
import type { OpenCodeHost } from './host';
import { v1 } from './v1';
import { v2 } from './v2';

// A tool server handed to OpenCode: a command it starts, or one it reaches over HTTP
export type Server =
  | { type: 'local'; command: string[]; environment?: Record<string, string> }
  | { type: 'remote'; url: string; headers?: Record<string, string> };

// OpenCode asking whether one tool call may go ahead: what it does, to what, and the call it came from
export type Ask = {
  kind: 'ask';
  id: string;
  session: string;
  action: string;
  resources: string[];
  metadata: Record<string, unknown>;
  call?: { message: string; id: string };
};

export type Event = { kind: 'text'; session: string; delta: string } | { kind: 'idle'; session: string } | Ask;

export type Turn = {
  done: boolean;
  text: string;
  error?: string;
  tokens: { input: number; output: number };
};

// What crew needs from an OpenCode server, said the same way for each version's own routes
export interface OpenCodeApi {
  // A route that answers once the server is free
  health: string;
  events: string;
  // The run's own config: crew's agent, asked about every tool but the in-process servers it already guards
  config(prompt: string, servers: Record<string, Server>, guarded: string[]): object;
  models(): Promise<OpenCodeModel[]>;
  // The plugins the user's config loads, which run inside OpenCode where the guard cannot see
  plugins(): Promise<string[]>;
  // Waits for the named servers, and says every server the folder has
  connectTools(names: string[], signal: AbortSignal): Promise<string[]>;
  openSession(model: string, resume?: string | null, fork?: boolean): Promise<string>;
  lastMessage(session: string): Promise<string>;
  prompt(session: string, model: string, text: string, images: Image[]): Promise<void>;
  // undefined while the turn runs; a retry past its limit throws
  turn(session: string, before: string, signal: AbortSignal): Promise<Turn | undefined>;
  // Reads one event of the feed; it keeps what it needs between events
  reader(): (data: unknown) => Event | undefined;
  pending(): Promise<Ask[]>;
  answer(ask: Ask, allow: boolean, message?: string): Promise<void>;
  input(ask: Ask): Promise<Record<string, unknown>>;
  abort(session: string): Promise<void>;
  probe(model: string): Promise<'ok' | 'rate' | 'failed'>;
}

// v2 has no Windows build, and both name their versions from 1 and 2
export function openCodeApi(version: string, request: OpenCodeHost['request'], directory: string) {
  if (version.startsWith('1.')) return v1(request, directory);
  if (version.startsWith('2.')) return v2(request, directory);
  return null;
}

export function openCodeModelRef(model: string) {
  const slash = model.indexOf('/');
  if (slash < 1 || slash === model.length - 1) throw new Error(`Invalid OpenCode model: ${model}`);
  return { provider: model.slice(0, slash), model: model.slice(slash + 1) };
}

// A plugin as the user would know it: its file's name, or its package without the version
export function pluginName(spec: unknown) {
  const name = String(Array.isArray(spec) ? spec[0] : spec);
  if (name.startsWith('file:') || /[\\/]/.test(name.replace(/^@[^/]+\//, ''))) return name.split(/[\\/]/).pop()!;
  return name.replace(/(.)@[^@]*$/, '$1');
}

// A model's own tool calls and text input decide whether crew can run on it; Ollama's come first
export function sortModels(models: OpenCodeModel[]) {
  return models.sort((a, b) => Number(b.provider === 'ollama') - Number(a.provider === 'ollama'));
}
