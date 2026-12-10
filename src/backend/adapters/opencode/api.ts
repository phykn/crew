import type { Image } from '../../../shared';
import type { OpenCodeModel } from '../../domain/providers';
import { type OpenCodeHost, supportedOpenCode } from './host';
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

// What a run adds to the config: the app's own servers, which guard their calls themselves, and the gate plugin's file
export type Run = { guarded: string[]; plugin?: string };

export type Turn = {
  done: boolean;
  text: string;
  error?: string;
  tokens: { input: number; output: number };
};

// What a version needs said before its server runs, and how to reach that server once it does
export interface OpenCodeShape {
  // A route that answers once the server is free
  health: string;
  // The crew agent's config: for a run every tool asks, and otherwise none is offered
  config(prompt: string, servers: Record<string, Server>, run?: Run): object;
  // The source of a plugin that posts each call to the gate just before it runs, for a version that loads one
  plugin?(url: string, token: string): string;
  connect(request: OpenCodeHost['request'], directory: string): OpenCodeApi;
}

// What crew needs from an OpenCode server, said the same way for each version's own routes
export interface OpenCodeApi {
  events: string;
  models(): Promise<OpenCodeModel[]>;
  // The plugins the user's config loads, which run inside OpenCode where the guard cannot see
  plugins(): Promise<string[]>;
  // OpenCode's own tools, its custom ones among them but no server's, for a version with the gate plugin
  tools?(): Promise<string[]>;
  // Waits for the named servers, and says every server the folder has
  connectTools(names: string[], signal: AbortSignal): Promise<string[]>;
  // `servers` are those whose tools the session may ask about
  openSession(model: string, resume?: string | null, fork?: boolean, servers?: string[]): Promise<string>;
  lastMessage(session: string): Promise<string>;
  prompt(session: string, model: string, text: string, images: Image[]): Promise<void>;
  // undefined while the turn runs; a retry past its limit throws
  turn(session: string, before: string, signal: AbortSignal): Promise<Turn | undefined>;
  // Reads one event of the feed; it keeps what it needs between events
  reader(): (data: unknown) => Event | undefined;
  pending(): Promise<Ask[]>;
  // Permissions the user saved for the folder in their own OpenCode, which would answer before the guard is asked
  saved?(): Promise<string[]>;
  answer(ask: Ask, allow: boolean, message?: string): Promise<void>;
  input(ask: Ask): Promise<Record<string, unknown>>;
  abort(session: string): Promise<void>;
  // Takes a session crew is done with out of the user's own OpenCode history
  remove(session: string): Promise<void>;
  probe(model: string): Promise<'ok' | 'rate' | 'failed'>;
}

export function openCodeShape(version: string) {
  if (!supportedOpenCode(version)) return null;
  return version.startsWith('1.') ? v1 : v2;
}

// OpenCode names an MCP tool after its server and the tool, with anything else in the server's name an underscore
export const toolPrefix = (server: string) => server.replace(/[^a-zA-Z0-9_-]/g, '_') + '_';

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
