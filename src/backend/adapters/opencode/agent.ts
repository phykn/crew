import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { Image } from '../../../shared';
import type { AgentInput, AgentRun, LocalAgent } from '../../app/ports';
import { skipped, type RunOutput } from '../../domain/records';
import { listModels, openCodeCatalog, openCodeModelRef, reply, textOf } from './check';
import { findOpenCode, type OpenCodeHost, prepareOpenCode, sharedProviders, startOpenCode } from './host';
import { serveMcp } from './mcp';

const session = z.object({ id: z.string() });
const status = z.record(
  z.string(),
  z.object({ type: z.string(), attempt: z.number().optional(), message: z.string().optional() }),
);
const history = z.array(
  z.object({
    info: z.looseObject({
      id: z.string(),
      role: z.string(),
      time: z.looseObject({ completed: z.number().optional() }),
      error: z.unknown().optional(),
      tokens: z.object({ input: z.number(), output: z.number() }).optional(),
    }),
    parts: reply.shape.parts,
  }),
);
const mcpStatus = z.record(z.string(), z.object({ status: z.string(), error: z.string().optional() }));
const event = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message.part.updated'),
    properties: z.object({ part: z.looseObject({ id: z.string(), sessionID: z.string(), type: z.string() }) }),
  }),
  z.object({
    type: z.literal('message.part.delta'),
    properties: z.object({ sessionID: z.string(), partID: z.string(), field: z.string(), delta: z.string() }),
  }),
  z.object({ type: z.literal('session.idle'), properties: z.object({ sessionID: z.string() }) }),
]);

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

// OpenCode names an MCP tool after its server and the tool, with anything else in the server's name made an underscore
export function runConfig(input: AgentInput, servers: Record<string, object>) {
  const own = Object.keys(servers).map((name) => `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_*`);
  const tools = { '*': false, ...Object.fromEntries(own.map((name) => [name, true])) };
  const permission = { '*': 'deny', ...Object.fromEntries(own.map((name) => [name, 'allow'])) };
  return {
    autoupdate: false,
    share: 'disabled',
    ...sharedProviders(),
    agent: {
      crew: {
        mode: 'primary',
        prompt: `${input.system}\n\nProject folder: ${input.cwd}\nUse the crew_project tools for local files and shell commands.`,
        tools,
        permission,
      },
    },
    default_agent: 'crew',
    mcp: servers,
    tools,
    permission,
  };
}

class OpenCodeRun implements AgentRun {
  readonly model: string;
  sessionRef: string | null;
  private readonly controller = new AbortController();
  private readonly queue: { text: string; images: Image[] }[] = [];
  private host?: OpenCodeHost;
  private at = '';
  private closed = false;
  private structured: unknown;
  private vision = false;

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
      const workspace = path.join(this.state, 'workspace');
      await mkdir(workspace, { recursive: true });
      this.at = '?' + new URLSearchParams({ directory: workspace });
      dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
      bridge = await serveMcp(this.input, signal, (value) => {
        this.structured = value;
      });
      const file = path.join(dir, 'opencode.json');
      await writeFile(file, JSON.stringify(runConfig(this.input, bridge.servers)), { mode: 0o600 });
      await prepareOpenCode(binary, this.state, signal);
      this.host = await startOpenCode(binary, dir, this.state, file, signal);
      const model = (await listModels(this.host.request, this.at)).find(({ id }) => id === this.model);
      if (!model) throw new Error(`OpenCode model unavailable: ${this.model}`);
      this.vision = model.vision;
      await this.connectTools(Object.keys(bridge.servers));
      await this.openSession();
      out.sessionRef = this.sessionRef;
      if (this.input.schema) {
        this.queue[0].text += '\n\nWhen you finish the work, call crew_project_submit_result with the final result.';
      }
      while (this.queue.length) {
        const next = this.queue.shift()!;
        await this.send(next, out);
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
      if (dir) await rm(dir, { recursive: true, force: true });
    }
    return out;
  }

  // The first status read waits for the folder's MCP servers; one still not connected gets one explicit connect
  private async connectTools(servers: string[]) {
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(60_000)]);
    const { request } = this.host!;
    const read = async () => mcpStatus.parse(await (await request('/mcp' + this.at, { signal })).json());
    try {
      const first = await read();
      const pending = servers.filter((name) => first[name]?.status !== 'connected');
      if (!pending.length) return;
      for (const name of pending) {
        await request(`/mcp/${encodeURIComponent(name)}/connect${this.at}`, { body: {}, signal });
      }
      const status = await read();
      const missing = pending.find((name) => status[name]?.status !== 'connected');
      if (missing) {
        const why = status[missing]?.error ?? status[missing]?.status ?? 'not configured';
        throw new Error(`OpenCode could not connect to ${missing}: ${why}`);
      }
    } catch (error) {
      throw toolWaitError(signal, servers) ?? error;
    }
  }

  private async openSession() {
    const { request } = this.host!;
    if (this.input.resume) {
      const route = `/session/${encodeURIComponent(this.input.resume)}`;
      const res = this.input.fork
        ? await request(route + '/fork' + this.at, { body: {} })
        : await request(route + this.at);
      this.sessionRef = session.parse(await res.json()).id;
      return;
    }
    this.sessionRef = session.parse(await (await request('/session' + this.at, { body: {} })).json()).id;
  }

  private async send(next: { text: string; images: Image[] }, out: RunOutput) {
    if (next.images.length && !this.vision) throw new Error(`This model does not support images: ${this.model}`);
    const { request } = this.host!;
    const route = `/session/${encodeURIComponent(this.sessionRef!)}`;
    const read = async (limit: number, signal?: AbortSignal) =>
      history.parse(await (await request(`${route}/message${this.at}&limit=${limit}`, { signal })).json());
    const before = (await read(1)).at(-1)?.info.id ?? '';
    const events = new AbortController();
    const signal = AbortSignal.any([events.signal, this.controller.signal]);
    let streamed = false;
    const streamText = this.follow(await request('/event' + this.at, { signal }), signal, (delta) => {
      streamed = true;
      this.input.onText?.(delta);
    });
    try {
      await request(`${route}/prompt_async${this.at}`, {
        body: {
          agent: 'crew',
          model: openCodeModelRef(this.model),
          parts: [
            { type: 'text', text: next.text },
            ...next.images.map((image, n) => ({
              type: 'file',
              mime: image.mediaType,
              filename: `image-${n + 1}`,
              url: `data:${image.mediaType};base64,${image.data}`,
            })),
          ],
        },
      });
      const replies = await this.settle(read, before);
      const { info, parts } = replies.at(-1)!;
      if (info.error) throw new Error(`OpenCode reply failed: ${JSON.stringify(info.error).slice(0, 500)}`);
      out.text = textOf(parts);
      out.usage.turns++;
      for (const { info } of replies) {
        out.usage.inputTokens += info.tokens?.input ?? 0;
        out.usage.outputTokens += info.tokens?.output ?? 0;
      }
      // The feed runs behind the reply, so its last deltas are let in until the session says it is idle
      await Promise.race([streamText, delay(2000)]);
      if (!streamed && out.text) this.input.onText?.(out.text);
    } finally {
      events.abort();
      await streamText;
    }
  }

  // The turn's end is asked for rather than awaited: a request held open or a quiet feed is dropped after five minutes
  private async settle(
    read: (limit: number, signal?: AbortSignal) => Promise<z.infer<typeof history>>,
    before: string,
  ) {
    for (let idle = 0; ; ) {
      await delay(500, undefined, { signal: this.controller.signal });
      // OpenCode stops answering while it installs packages, so a read that hangs is asked again
      const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(10_000)]);
      const ask = async <T>(read: () => Promise<T>) =>
        read().catch((error) => {
          if (this.controller.signal.aborted || error?.name !== 'TimeoutError') throw error;
          return undefined;
        });
      const now = await ask(async () =>
        status.parse(await (await this.host!.request('/session/status' + this.at, { signal })).json()),
      );
      if (!now) continue;
      const current = now[this.sessionRef!];
      // OpenCode retries a failing provider without end; a run that fails is retried by the crew after a wait
      if (current?.type === 'retry' && (current.attempt ?? 0) >= 5) {
        throw new Error(`OpenCode gave up on the model: ${current.message ?? 'retrying'}`);
      }
      if (current && current.type !== 'idle') {
        idle = 0;
        continue;
      }
      const history = await ask(() => read(50, signal));
      if (!history) continue;
      // Message ids rise with time, so the turn's replies are the assistant ones after the last message before it
      const replies = history.filter(({ info }) => info.role === 'assistant' && info.id > before);
      if (replies.at(-1)?.info.time.completed) return replies;
      // A prompt OpenCode turned away leaves the session idle with no reply
      if (++idle >= 20) throw new Error('OpenCode did not start a reply');
    }
  }

  // A feed that drops is opened again; a part counts once it is seen to be text, since reasoning streams the same way
  private async follow(first: Response, signal: AbortSignal, onText: (delta: string) => void) {
    const text = new Set<string>();
    for (let stream: Response | undefined = first; !signal.aborted; stream = undefined) {
      try {
        stream ??= await this.host!.request('/event' + this.at, { signal });
        if (await this.readText(stream, text, onText)) return;
      } catch {
        // A dropped feed is opened again after a breath, unless the turn is over
      }
      await delay(500, undefined, { signal }).catch(() => undefined);
    }
  }

  private async readText(stream: Response, text: Set<string>, onText: (delta: string) => void) {
    let pending = '';
    const decoder = new TextDecoder();
    for await (const chunk of stream.body!) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const parsed = event.safeParse(JSON.parse(line.slice(5)));
        if (!parsed.success) continue;
        const { data } = parsed;
        if (data.type === 'session.idle') {
          if (data.properties.sessionID === this.sessionRef) return true;
        } else if (data.type === 'message.part.updated') {
          const { part } = data.properties;
          if (part.sessionID === this.sessionRef && part.type === 'text') text.add(part.id);
        } else if (data.properties.field === 'text' && text.has(data.properties.partID)) {
          onText(data.properties.delta);
        }
      }
    }
    return false;
  }

  say(text: string, images: Image[] = []) {
    if (this.closed || this.controller.signal.aborted) return false;
    this.queue.push({ text, images });
    return true;
  }

  async stop() {
    this.controller.abort();
    if (this.host && this.sessionRef) {
      await this.host
        .request(`/session/${encodeURIComponent(this.sessionRef)}/abort${this.at}`, {
          body: {},
          signal: AbortSignal.timeout(1000),
        })
        .catch(() => undefined);
    }
  }
}
