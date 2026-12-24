import { realpathSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { Image } from '../../../shared';
import type { AgentInput, AgentRun, LocalAgent, ToolGate } from '../../app/ports';
import { skipped, type RunOutput } from '../../domain/records';
import { Words } from '../words';
import { type Ask, type Event, type OpenCodeApi, OpenCodeFailure, openCodeShape, toolPrefix } from './api';
import { loadUserKit } from '../files/crew';
import { openCodeCatalog, removeSessions } from './check';
import {
  clearDir,
  findOpenCode,
  type OpenCodeHost,
  OpenCodeRequestError,
  prepareOpenCode,
  startOpenCode,
} from './host';
import { RESULT_TOOLS, serveMcp, SHELL_TOOLS } from './mcp';

export class OpenCodeAgent implements LocalAgent {
  constructor(
    private state: string,
    private binary: () => string | null,
  ) {}

  start(input: AgentInput) {
    return new OpenCodeRun(this.state, this.binary(), input);
  }

  models(selected?: string) {
    return openCodeCatalog(this.state, this.binary(), selected);
  }

  async check(model: string) {
    const result = await openCodeCatalog(this.state, this.binary(), model, true);
    return result.ok ? ({ ok: true, who: model } as const) : result;
  }

  private forgetting = Promise.resolve();

  // One at a time, since removing a project forgets each of its sessions at once
  forget(cwd: string, sessions: string[]) {
    if (!sessions.length) return this.forgetting;
    this.forgetting = this.forgetting.then(() => removeSessions(this.state, this.binary(), cwd, sessions));
    return this.forgetting;
  }
}

// The wait's own timeout says a bare TimeoutError; a run that dies there should say what never connected
export function toolWaitError(signal: AbortSignal, servers: string[]): Error | undefined {
  if (signal.reason?.name !== 'TimeoutError') return undefined;
  return new Error(`OpenCode did not connect to the crew tools (${servers.join(', ')}) within 60 seconds`);
}

// Asks that only read, or that OpenCode makes on top of a call it already asked about; reaching outside the folder
// (external_directory) is judged by the write or command that does it
const LOOKING = ['read', 'glob', 'grep', 'list', 'lsp', 'todowrite', 'doom_loop', 'external_directory'];
const named = (value: unknown): value is string => typeof value === 'string' && value !== '';

function serverOf(tool: string, servers: string[]) {
  return servers.filter((name) => tool.startsWith(toolPrefix(name))).sort((a, b) => b.length - a.length)[0];
}

// What one OpenCode ask is, said as the calls the crew's guard knows; null refuses a call whose reach it cannot tell
export function guardCalls(
  ask: Pick<Ask, 'action' | 'resources' | 'metadata'>,
  input: Record<string, unknown>,
  cwd: string,
  servers: string[],
  guarded: string[],
): [string, Record<string, unknown>][] | null {
  const { action, resources, metadata } = ask;
  // An MCP resource read asks as a read, which the config already refuses
  if (action === 'read' && resources.some((resource) => resource.startsWith('mcp:'))) return null;
  if (LOOKING.includes(action)) return [];
  if (action === 'edit') {
    // OpenCode 2's worktree removal asks as an edit of a whole folder, which no file rule covers
    if (named(input.directory)) return null;
    const entries = (Array.isArray(metadata.files) ? metadata.files : []) as Record<string, unknown>[];
    // OpenCode 1 lists a patch's files by full path, a move naming both ends, and 2 by name in the folder
    const listed = entries.flatMap((entry) => [entry.filePath ?? entry.file, entry.movePath]).filter(named);
    // A patch's filepath is every file joined in one line, so it counts only when no list is given
    const given = [metadata.filepath, input.filePath, input.file_path, input.path].filter(named);
    const files = [
      ...new Set((listed.length ? listed : given.length ? given : resources).map((file) => path.resolve(cwd, file))),
    ];
    if (!files.length) return null;
    // A file it writes whole, or one it makes (a diff from nothing), is a Write; any other change is an Edit
    const diffs = entries.length ? entries.map((entry) => entry.patch) : [metadata.diff];
    const made = diffs.every((diff) => typeof diff === 'string' && diff.includes('@@ -0,0 '));
    const whole = typeof input.content === 'string' && input.oldString === undefined;
    const tool = whole || made ? 'Write' : 'Edit';
    return files.map((file) => [tool, { file_path: file }]);
  }
  if (action === 'webfetch') return [['WebFetch', { url: metadata.url ?? input.url ?? resources[0] }]];
  if (action === 'websearch') return [['WebSearch', { query: input.query ?? resources[0] }]];
  const server = serverOf(action, servers);
  // The app's own servers judge each call themselves
  if (server && guarded.includes(server)) return [];
  if (server) return [[`mcp__${server}__${action.slice(server.length + 1)}`, input]];
  return [[action, input]];
}

// OpenCode 1's own tools, which ask before they run (the shell aside, which the gate judges)
const ASKING = [
  'read',
  'glob',
  'grep',
  'edit',
  'write',
  'apply_patch',
  'webfetch',
  'websearch',
  'todowrite',
  'lsp',
  'invalid',
];

// OpenCode's tools by the names the window knows what a member is doing by
const SEEN: Record<string, string> = {
  read: 'Read',
  glob: 'Glob',
  grep: 'Grep',
  list: 'LS',
  write: 'Write',
  edit: 'Edit',
  apply_patch: 'Edit',
  bash: 'Bash',
  webfetch: 'WebFetch',
  websearch: 'WebSearch',
  todowrite: 'TodoWrite',
};
export function seenCall(
  tool: string,
  args: Record<string, unknown>,
  servers: string[],
): [string, Record<string, unknown>] {
  // OpenCode 2's shell is crew's own server, whose one tool runs a command
  if (tool.startsWith(toolPrefix(SHELL_TOOLS))) return ['Bash', args];
  const server = serverOf(tool, servers);
  if (server) return [`mcp__${server}__${tool.slice(toolPrefix(server).length)}`, args];
  const file = args.filePath ?? args.file_path ?? args.path;
  return [SEEN[tool] ?? tool, named(file) ? { ...args, file_path: file } : args];
}

// A shell run from another folder writes where its command's paths, read against the project, do not say
function shell(command: unknown, workdir: unknown, cwd: string): [string, Record<string, unknown>][] | null {
  if (!named(command)) return null;
  if (workdir === undefined || workdir === null) return [['Bash', { command }]];
  // The same folder may be named through a link, or in another letter case on Windows
  const real = (file: string) => {
    try {
      return realpathSync.native(path.resolve(cwd, file));
    } catch {
      return path.resolve(cwd, file);
    }
  };
  if (!named(workdir) || real(workdir) !== real('.')) return null;
  return [['Bash', { command }]];
}

// What the gate plugin, which sees every call just before it runs, must judge itself: the shell, and any tool that never asks
export function gateCalls(
  tool: string,
  args: Record<string, unknown>,
  cwd: string,
  servers: string[],
  own: string[],
): [string, Record<string, unknown>][] | null {
  if (tool === 'bash' || tool === 'shell') return shell(args.command, args.workdir, cwd);
  // An MCP resource is read past the server's own tools, which the member may not hold
  if (['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'].includes(tool)) return null;
  if (ASKING.includes(tool)) return [];
  // A custom tool named like a server's is still OpenCode's own, which never asks
  if (!own.includes(tool) && serverOf(tool, servers)) return [];
  return [[tool, args]];
}

// Every call in an ask must pass; the first refusal says why
async function judge(calls: [string, Record<string, unknown>][] | null, gate: ToolGate) {
  if (!calls) return 'Refused by the crew guard: it could not tell which files or command this call reaches.';
  for (const [tool, input] of calls) {
    const decision = await gate(tool, input);
    if (decision.behavior === 'deny') return decision.message;
  }
  return null;
}

function systemOf(input: AgentInput) {
  const result = input.schema ? `\nWhen you finish the work, call ${RESULT_TOOLS}_submit with the final result.` : '';
  return `${input.system}\n\nProject folder: ${input.cwd}${result}`;
}

const squeezed = (text: string) => text.replace(/\s+/g, ' ').trim();

class OpenCodeRun implements AgentRun {
  readonly model: string;
  sessionRef: string | null;
  private readonly controller = new AbortController();
  private readonly queue: { text: string; images: Image[] }[] = [];
  private api?: OpenCodeApi;
  private host?: OpenCodeHost;
  private bridge?: Awaited<ReturnType<typeof serveMcp>>;
  private dir?: string;
  private closed = false;
  private structured: unknown;
  private vision = false;
  private servers: string[] = [];
  private own: string[] = [];
  private held: string[] = [];
  private guarded: string[] = [];
  private readonly answered = new Set<string>();
  private readonly words: Words;

  constructor(
    private state: string,
    private binary: string | null,
    private input: AgentInput,
  ) {
    this.model = input.model;
    this.words = new Words(input.onText);
    this.sessionRef = input.fork ? null : (input.resume ?? null);
  }

  async run(prompt: string, images: Image[] = []): Promise<RunOutput> {
    const signal = this.controller.signal;
    const out = skipped('done');
    this.queue.unshift({ text: prompt, images });
    try {
      await this.open(signal, out);
      while (this.queue.length) {
        await this.send(this.queue.shift()!, out);
        this.input.onReply?.(out.text, this.queue.length > 0);
      }
      if (this.structured !== undefined) {
        out.structured = this.structured;
      } else if (this.input.schema) {
        const value = JSON.parse(out.text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
        out.structured = z.fromJSONSchema(this.input.schema).parse(value);
      }
    } catch (error) {
      out.status = signal.aborted ? 'stopped' : 'failed';
      out.error = signal.aborted ? undefined : error instanceof Error ? error.message : String(error);
      if (!signal.aborted && error instanceof OpenCodeFailure) out.cause = error.why;
      out.text ||= this.words.text;
    } finally {
      this.closed = true;
      // A side question's copy is never continued, so it leaves no trace in the user's OpenCode
      if (this.input.fork && this.sessionRef) await this.api?.remove(this.sessionRef).catch(() => undefined);
      // A guard card answered after the run is over must not let its tool call go ahead
      this.controller.abort();
      await this.host?.close();
      await this.bridge?.close();
      if (this.dir) await clearDir(this.dir);
    }
    return out;
  }

  // Starts the user's OpenCode behind the guard, with the crew's tools connected, and opens the session
  private async open(signal: AbortSignal, out: RunOutput) {
    signal.throwIfAborted();
    const found = await findOpenCode(this.binary);
    if (!found) throw new Error(`OpenCode not found${this.binary ? ` at ${this.binary}` : ''}`);
    const { binary, version } = found;
    const shape = openCodeShape(version);
    if (!shape) throw new Error(`OpenCode ${version || '?'} is not supported`);
    const dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
    this.dir = dir;
    let loaded = () => {};
    const ready = new Promise<void>((resolve) => (loaded = resolve));
    const bridge = await serveMcp(
      this.input,
      signal,
      (value) => {
        this.structured = value;
      },
      (body) => this.gate(body, loaded),
      !shape.plugin,
    );
    this.bridge = bridge;
    let plugin: string | undefined;
    if (shape.plugin) {
      plugin = path.join(dir, 'crew-gate.js');
      await writeFile(plugin, shape.plugin(bridge.gate.url, bridge.gate.token), { mode: 0o600 });
    }
    const file = path.join(dir, 'opencode.json');
    const config = shape.config(systemOf(this.input), bridge.servers, { guarded: bridge.guarded, plugin });
    await writeFile(file, JSON.stringify(config), { mode: 0o600 });
    this.guarded = bridge.guarded;
    // OpenCode would merge the user's server of the same name into the app's own, and the calls would go astray
    const clash = Object.keys(loadUserKit().servers).filter((name) => bridge.guarded.includes(name));
    if (clash.length)
      throw new Error(
        `Your OpenCode config has an MCP server named ${clash.join(', ')}, a name crew uses for its own tools; rename it in OpenCode`,
      );
    this.held = Object.keys(bridge.servers);
    await prepareOpenCode(binary, shape.health, this.state, signal);
    this.host = await startOpenCode(binary, this.input.cwd, file, signal);
    const api = shape.connect(this.host.request, this.input.cwd);
    this.api = api;
    const model = (await api.models()).find(({ id }) => id === this.model);
    if (!model) throw new Error(`OpenCode model unavailable: ${this.model}`);
    this.vision = model.vision;
    const wait = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    this.servers = await api.connectTools(this.held, wait).catch((error) => {
      throw toolWaitError(wait, this.held) ?? error;
    });
    this.own = (await api.tools?.()) ?? [];
    // The shell is left to the gate, so no turn starts before it is known to stand
    if (plugin) {
      await Promise.race([
        ready,
        delay(60_000, undefined, { signal }).then(() => {
          throw new Error('OpenCode did not load the crew guard plugin');
        }),
      ]);
    }
    const saved = (await api.saved?.()) ?? [];
    if (saved.length) {
      throw new Error(
        `OpenCode has "always allow" answers saved for this project (${saved.join(', ')}), which would pass the crew guard; remove them in OpenCode first`,
      );
    }
    this.sessionRef = await api
      .openSession(this.model, this.input.resume, this.input.fork, this.held)
      .catch((error) => {
        // The user may have deleted it in OpenCode, or it was made by another version
        if (this.input.resume && error instanceof OpenCodeRequestError && [400, 404].includes(error.status))
          out.lost = true;
        throw error;
      });
    out.sessionRef = this.sessionRef;
  }

  private async send(next: { text: string; images: Image[] }, out: RunOutput) {
    if (next.images.length && !this.vision) throw new Error(`This model does not support images: ${this.model}`);
    const api = this.api!;
    const session = this.sessionRef!;
    const before = await api.lastMessage(session);
    out.text = '';
    this.words.clear();
    let block: string | undefined;
    const events = new AbortController();
    const signal = AbortSignal.any([events.signal, this.controller.signal]);
    let idle = false;
    const feed = this.follow(signal, (event) => {
      if (event.session !== session) return;
      if (event.kind === 'text') {
        if (event.block !== block) this.words.settle();
        block = event.block;
        this.words.add(event.delta);
      } else if (event.kind === 'idle') {
        idle = true;
      } else {
        void this.decide(event);
      }
    });
    try {
      await api.prompt(session, this.model, next.text, next.images);
      const turn = await this.settle(session, before);
      out.usage.turns++;
      out.usage.inputTokens += turn.tokens.input;
      out.usage.outputTokens += turn.tokens.output;
      out.text = turn.text;
      if (turn.error) throw turn.error;
      // The feed runs behind the reply, so its last deltas are let in until the session says it is idle
      for (let n = 0; n < 20 && !idle; n++) await delay(100);
      if (!this.words.text) this.words.settle(out.text);
      // OpenCode trims what it keeps, so the same words are saved spaced as they were streamed
      else if (squeezed(this.words.text) === squeezed(out.text)) out.text = this.words.text;
    } finally {
      events.abort();
      await feed;
    }
  }

  // Each ask is answered once, whether it came on the feed or was found waiting
  private async decide(ask: Ask) {
    if (this.answered.has(ask.id)) return;
    this.answered.add(ask.id);
    const api = this.api!;
    try {
      const input = await api.input(ask);
      // An ask names what it reaches even where the call's own arguments are not told
      this.input.onTool?.(
        ...seenCall(ask.action, { path: ask.resources[0], pattern: ask.resources[0], ...input }, this.servers),
      );
      const refused = await judge(
        guardCalls(ask, input, this.input.cwd, this.servers, this.guarded),
        this.input.canUseTool,
      );
      if (this.controller.signal.aborted) return;
      await api.answer(ask, refused === null, refused ?? undefined);
    } catch (error) {
      if (this.controller.signal.aborted) return;
      // An ask left unanswered is found again among the waiting ones
      await api
        .answer(ask, false, `The crew guard could not check this call: ${String(error)}`)
        .catch(() => this.answered.delete(ask.id));
    }
  }

  private readonly gated = new Map<string, Promise<string | null>>();

  // The gate plugin asks once per call, and again with the same call if its request was cut
  private async gate(body: unknown, loaded: () => void) {
    const { ready, tool, call, args } = (body ?? {}) as {
      ready?: boolean;
      tool?: string;
      call?: string;
      args?: object;
    };
    if (ready) {
      loaded();
      return {};
    }
    if (typeof tool !== 'string') return { refused: 'Refused by the crew guard: the call was not named.' };
    // The user's servers start for every run, but a member may call only those it holds
    const server = this.own.includes(tool) ? undefined : serverOf(tool, this.servers);
    if (server && !this.held.includes(server))
      return { refused: `Refused by the crew guard: the ${server} tools are not given to this member.` };
    this.input.onTool?.(...seenCall(tool, { ...args }, this.servers));
    // A provider may give the same call id again in a later reply, so a call is known by what it does too
    const key = call ? `${call} ${tool} ${JSON.stringify(args ?? {})}` : undefined;
    let answer = key ? this.gated.get(key) : undefined;
    if (!answer) {
      answer = this.controller.signal.aborted
        ? Promise.resolve('The run is over.')
        : judge(gateCalls(tool, { ...args }, this.input.cwd, this.servers, this.own), this.input.canUseTool).catch(
            (error) => `The crew guard could not check this call: ${String(error)}`,
          );
      if (key) {
        this.gated.set(key, answer);
        // Kept only long enough to answer a cut request again, so a later call with the same id is judged afresh
        void answer.finally(() => setTimeout(() => this.gated.delete(key), 5000).unref());
      }
    }
    return { refused: await answer };
  }

  // The turn's end is asked for rather than awaited: a request held open or a quiet feed is dropped after five minutes
  private async settle(session: string, before: string) {
    const api = this.api!;
    for (let idle = 0; ; ) {
      await delay(500, undefined, { signal: this.controller.signal });
      // OpenCode stops answering while it installs packages, so a read that hangs is asked again
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(10_000)]);
      const turn = await api.turn(session, before, signal).catch((error) => {
        if (this.controller.signal.aborted || error?.name !== 'TimeoutError') throw error;
        return undefined;
      });
      if (!turn) {
        idle = 0;
        // An ask the feed dropped is still waiting
        for (const ask of await api.pending().catch(() => [])) if (ask.session === session) void this.decide(ask);
        continue;
      }
      if (turn.done) return turn;
      // A prompt OpenCode turned away leaves the session idle with no reply
      if (++idle >= 20) throw new Error('OpenCode did not start a reply');
    }
  }

  // A feed that drops is opened again after a breath, until the turn is over
  private async follow(signal: AbortSignal, on: (event: Event) => void) {
    const api = this.api!;
    while (!signal.aborted) {
      try {
        const stream = await this.host!.request(api.events, { signal });
        const read = api.reader();
        let pending = '';
        const decoder = new TextDecoder();
        for await (const chunk of stream.body!) {
          pending += decoder.decode(chunk, { stream: true });
          const lines = pending.split('\n');
          pending = lines.pop()!;
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const event = read(JSON.parse(line.slice(5)));
            if (event) on(event);
          }
        }
      } catch {
        // Dropped; opened again below
      }
      await delay(500, undefined, { signal }).catch(() => undefined);
    }
  }

  say(text: string, images: Image[] = []) {
    if (this.closed || this.controller.signal.aborted) return false;
    this.queue.push({ text, images });
    return true;
  }

  async stop() {
    // The session is stopped while its host still runs, so a command at work is ended by OpenCode
    if (this.api && this.sessionRef) await this.api.abort(this.sessionRef).catch(() => undefined);
    this.controller.abort();
  }
}
