import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { Image } from '../../../shared';
import type { AgentInput, AgentRun, LocalAgent, ToolGate } from '../../app/ports';
import { skipped, type RunOutput } from '../../domain/records';
import { type Ask, type Event, type OpenCodeApi, openCodeApi } from './api';
import { openCodeCatalog } from './check';
import { clearDir, findOpenCode, type OpenCodeHost, openCodeVersion, prepareOpenCode, startOpenCode } from './host';
import { RESULT_TOOLS, serveMcp } from './mcp';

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
}

// The wait's own timeout says a bare TimeoutError; a run that dies there should say what never connected
export function toolWaitError(signal: AbortSignal, servers: string[]): Error | undefined {
  if (signal.reason?.name !== 'TimeoutError') return undefined;
  return new Error(`OpenCode did not connect to the crew tools (${servers.join(', ')}) within 60 seconds`);
}

// Asks that only read, or that OpenCode makes on top of a call it already asked about
const LOOKING = ['read', 'glob', 'grep', 'list', 'codesearch', 'lsp', 'todowrite', 'todoread', 'skill', 'doom_loop'];
// The crew hands work and questions on through its own tools
const DELEGATING = ['task', 'subagent', 'question'];
// Reaching outside the folder is judged by the write or command that does it
const PLACING = ['external_directory'];

// What one OpenCode ask is, said as the calls the crew's guard knows; null refuses it outright
export function guardCalls(
  ask: Pick<Ask, 'action' | 'resources' | 'metadata'>,
  input: Record<string, unknown>,
  cwd: string,
  servers: string[],
): [string, Record<string, unknown>][] | null {
  const { action, resources, metadata } = ask;
  if (LOOKING.includes(action) || PLACING.includes(action)) return [];
  if (DELEGATING.includes(action)) return null;
  if (['edit', 'write', 'patch', 'apply_patch', 'multiedit'].includes(action)) {
    const listed = Array.isArray(metadata.files)
      ? metadata.files.map((file) => (file as { file?: unknown }).file).filter((file) => typeof file === 'string')
      : [];
    const named = [metadata.filepath, input.filePath, input.file_path].filter((file) => typeof file === 'string');
    const files = [
      ...new Set(
        [...listed, ...named, ...(listed.length || named.length ? [] : resources)].map((file) =>
          path.resolve(cwd, file),
        ),
      ),
    ];
    // A file it writes whole, or one it makes (a diff from nothing), is a Write; any other change is an Edit
    const diffs = Array.isArray(metadata.files)
      ? metadata.files.map((file) => (file as { patch?: unknown }).patch)
      : [metadata.diff];
    const made = diffs.length > 0 && diffs.every((diff) => typeof diff === 'string' && diff.includes('@@ -0,0 '));
    const whole = typeof input.content === 'string' && input.oldString === undefined;
    const tool = action === 'write' || whole || made ? 'Write' : 'Edit';
    return files.map((file) => [tool, { file_path: file }]);
  }
  if (action === 'bash' || action === 'shell') {
    return [
      [
        'Bash',
        {
          command: String(metadata.command ?? input.command ?? resources[0] ?? ''),
        },
      ],
    ];
  }
  if (action === 'webfetch') return [['WebFetch', { url: metadata.url ?? input.url ?? resources[0] }]];
  if (action === 'websearch') return [['WebSearch', { query: input.query ?? resources[0] }]];
  // OpenCode names an MCP tool after its server and the tool, with anything else in the server's name an underscore
  const server = servers
    .filter((name) => action.startsWith(name.replace(/[^a-zA-Z0-9_-]/g, '_') + '_'))
    .sort((a, b) => b.length - a.length)[0];
  if (server) return [[`mcp__${server}__${action.slice(server.length + 1)}`, input]];
  return [[action, input]];
}

// Every call in an ask must pass; the first refusal says why
async function judge(calls: [string, Record<string, unknown>][] | null, gate: ToolGate) {
  if (!calls) return 'Use the crew tools to ask the user or a colleague; this tool is not for the crew.';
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

class OpenCodeRun implements AgentRun {
  readonly model: string;
  sessionRef: string | null;
  private readonly controller = new AbortController();
  private readonly queue: { text: string; images: Image[] }[] = [];
  private api?: OpenCodeApi;
  private host?: OpenCodeHost;
  private closed = false;
  private structured: unknown;
  private vision = false;
  private servers: string[] = [];
  private readonly answered = new Set<string>();

  constructor(
    private state: string,
    private binary: string | null,
    private input: AgentInput,
  ) {
    this.model = input.model;
    this.sessionRef = input.fork ? null : (input.resume ?? null);
  }

  async run(prompt: string, images: Image[] = []): Promise<RunOutput> {
    const signal = this.controller.signal;
    let dir: string | undefined;
    let bridge: Awaited<ReturnType<typeof serveMcp>> | undefined;
    const out = skipped('done');
    this.queue.unshift({ text: prompt, images });
    try {
      signal.throwIfAborted();
      const binary = findOpenCode(this.binary);
      if (!binary) throw new Error(`OpenCode not found${this.binary ? ` at ${this.binary}` : ''}`);
      const version = await openCodeVersion(binary);
      // The config and the warm-up need only the version's shape, before any server runs
      const shape = openCodeApi(version, async () => new Response(), this.input.cwd);
      if (!shape) throw new Error(`OpenCode ${version || '?'} is not supported`);
      dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
      bridge = await serveMcp(this.input, signal, (value) => {
        this.structured = value;
      });
      const file = path.join(dir, 'opencode.json');
      await writeFile(file, JSON.stringify(shape.config(systemOf(this.input), bridge.servers, bridge.guarded)), {
        mode: 0o600,
      });
      await prepareOpenCode(binary, shape.health, this.state, signal);
      this.host = await startOpenCode(binary, this.input.cwd, file, signal);
      const api = openCodeApi(version, this.host.request, this.input.cwd)!;
      this.api = api;
      const model = (await api.models()).find(({ id }) => id === this.model);
      if (!model) throw new Error(`OpenCode model unavailable: ${this.model}`);
      this.vision = model.vision;
      const names = Object.keys(bridge.servers);
      const wait = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
      this.servers = await api.connectTools(names, wait).catch((error) => {
        throw toolWaitError(wait, names) ?? error;
      });
      this.sessionRef = await api.openSession(this.model, this.input.resume, this.input.fork);
      out.sessionRef = this.sessionRef;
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
      out.error = signal.aborted ? undefined : String(error);
    } finally {
      this.closed = true;
      // A guard card answered after the run is over must not let its tool call go ahead
      this.controller.abort();
      await this.host?.close();
      await bridge?.close();
      if (dir) await clearDir(dir);
    }
    return out;
  }

  private async send(next: { text: string; images: Image[] }, out: RunOutput) {
    if (next.images.length && !this.vision) throw new Error(`This model does not support images: ${this.model}`);
    const api = this.api!;
    const session = this.sessionRef!;
    const before = await api.lastMessage(session);
    const events = new AbortController();
    const signal = AbortSignal.any([events.signal, this.controller.signal]);
    let streamed = false;
    let idle = false;
    const feed = this.follow(signal, (event) => {
      if (event.session !== session) return;
      if (event.kind === 'text') {
        streamed = true;
        this.input.onText?.(event.delta);
      } else if (event.kind === 'idle') {
        idle = true;
      } else {
        void this.decide(event);
      }
    });
    try {
      await api.prompt(session, this.model, next.text, next.images);
      const turn = await this.settle(session, before);
      if (turn.error) throw new Error(`OpenCode reply failed: ${turn.error}`);
      out.text = turn.text;
      out.usage.turns++;
      out.usage.inputTokens += turn.tokens.input;
      out.usage.outputTokens += turn.tokens.output;
      // The feed runs behind the reply, so its last deltas are let in until the session says it is idle
      for (let n = 0; n < 20 && !idle; n++) await delay(100);
      if (!streamed && out.text) this.input.onText?.(out.text);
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
      const refused = await judge(guardCalls(ask, input, this.input.cwd, this.servers), this.input.canUseTool);
      if (this.controller.signal.aborted) return;
      await api.answer(ask, refused === null, refused ?? undefined);
    } catch (error) {
      if (this.controller.signal.aborted) return;
      await api.answer(ask, false, `The crew guard could not check this call: ${String(error)}`).catch(() => {});
    }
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
    this.controller.abort();
    if (this.api && this.sessionRef) await this.api.abort(this.sessionRef).catch(() => undefined);
  }
}
