import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { Image } from '../../../shared';
import type { AgentInput, AgentRun, LocalAgent } from '../../app/ports';
import { skipped, type RunOutput } from '../../domain/records';
import { discoverModels, openCodeCatalog, openCodeModelRef } from './check';
import { startOpenCode } from './host';
import { serveMcp } from './mcp';

const session = z.object({ data: z.object({ id: z.string() }) });
const messages = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
      finish: z.string().optional(),
      tokens: z.object({ input: z.number(), output: z.number() }).optional(),
    }),
  ),
});
const textDelta = z.object({
  type: z.literal('session.text.delta'),
  data: z.object({ sessionID: z.string(), delta: z.string() }),
});

export class OpenCodeAgent implements LocalAgent {
  constructor(private state: string) {}

  start(input: AgentInput) {
    return new OpenCodeRun(this.state, input);
  }

  models(selected?: string) {
    return openCodeCatalog(this.state, selected);
  }

  async check(model: string) {
    const result = await openCodeCatalog(this.state, model, true);
    return result.ok ? ({ ok: true, who: model } as const) : result;
  }
}

const mcpStatus = z.object({
  data: z.array(z.object({ name: z.string(), status: z.object({ status: z.string(), error: z.string().optional() }) })),
});

// The wait's own timeout says a bare TimeoutError; a run that dies there should say what never connected
export function toolWaitError(error: unknown, signal: AbortSignal, servers: string[]): Error | undefined {
  if (signal.reason?.name !== 'TimeoutError') return undefined;
  return new Error(`OpenCode did not connect to the crew tools (${servers.join(', ')}) within 60 seconds`);
}

class OpenCodeRun implements AgentRun {
  readonly model: string;
  claudeId: string | null;
  private readonly controller = new AbortController();
  private readonly queue: { text: string; images: Image[] }[] = [];
  private host?: Awaited<ReturnType<typeof startOpenCode>>;
  private closed = false;
  private structured: unknown;
  private vision = false;

  constructor(
    private state: string,
    private input: AgentInput,
  ) {
    this.model = input.model;
    this.claudeId = input.fork ? null : (input.resume ?? null);
  }

  async run(prompt: string, images: Image[] = []): Promise<RunOutput> {
    const signal = this.controller.signal;
    let dir: string | undefined;
    let bridge: Awaited<ReturnType<typeof serveMcp>> | undefined;
    const out = skipped('done');
    this.queue.unshift({ text: prompt, images });
    try {
      signal.throwIfAborted();
      const workspace = path.join(this.state, 'workspace');
      await mkdir(workspace, { recursive: true });
      dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
      bridge = await serveMcp(this.input, signal, (value) => {
        this.structured = value;
      });
      const file = path.join(dir, 'opencode.json');
      const permissions = [
        { action: '*', resource: '*', effect: 'deny' },
        ...Object.keys(bridge.servers).map((name) => ({
          action: `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_*`,
          resource: '*',
          effect: 'allow',
        })),
      ];
      await writeFile(
        file,
        JSON.stringify({
          agents: {
            crew: {
              mode: 'primary',
              system: `${this.input.system}\n\nProject folder: ${this.input.cwd}\nUse the crew_project tools for local files and shell commands.`,
              permissions,
            },
          },
          default_agent: 'crew',
          mcp: { servers: bridge.servers },
          permissions,
        }),
        { mode: 0o600 },
      );
      this.host = await startOpenCode(dir, path.join(this.state, 'data'), file, signal);
      const models = await discoverModels(this.host.request, signal, (models) =>
        models.some(({ id }) => id === this.model),
      );
      const model = models.find(({ id }) => id === this.model);
      if (!model) throw new Error(`OpenCode model unavailable: ${this.model}`);
      this.vision = model.vision;
      await this.waitForTools(workspace, Object.keys(bridge.servers));
      await this.openSession(workspace);
      out.claudeId = this.claudeId;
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
      await this.host?.close();
      await bridge?.close();
      if (dir) await rm(dir, { recursive: true, force: true });
    }
    return out;
  }

  private async waitForTools(workspace: string, servers: string[]) {
    const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(60_000)]);
    const route = '/api/mcp?' + new URLSearchParams({ 'location[directory]': workspace });
    try {
      for (;;) {
        const response = await this.host!.request(route, { signal });
        const { data } = mcpStatus.parse(await response.json());
        const unavailable = data.find(({ name, status }) => servers.includes(name) && status.status === 'failed');
        if (unavailable)
          throw new Error(`OpenCode could not connect to ${unavailable.name}: ${unavailable.status.error}`);
        if (servers.every((name) => data.some((entry) => entry.name === name && entry.status.status === 'connected'))) {
          return;
        }
        await delay(150, undefined, { signal });
      }
    } catch (error) {
      throw toolWaitError(error, signal, servers) ?? error;
    }
  }

  private async openSession(workspace: string) {
    const { request } = this.host!;
    if (this.input.resume) {
      const route = `/api/session/${encodeURIComponent(this.input.resume)}`;
      const res = this.input.fork ? await request(route + '/fork', { body: {} }) : await request(route);
      this.claudeId = session.parse(await res.json()).data.id;
      return;
    }
    const model = openCodeModelRef(this.model);
    const res = await request('/api/session', { body: { location: { directory: workspace }, agent: 'crew', model } });
    this.claudeId = session.parse(await res.json()).data.id;
  }

  private async send(next: { text: string; images: Image[] }, out: RunOutput) {
    if (next.images.length && !this.vision) throw new Error(`This model does not support images: ${this.model}`);
    const { request } = this.host!;
    const id = encodeURIComponent(this.claudeId!);
    const route = `/api/session/${id}`;
    const latest = async () =>
      messages.parse(await (await request(route + '/message?type=assistant&limit=1')).json()).data[0];
    const previous = await latest();
    const events = new AbortController();
    const streamSignal = AbortSignal.any([events.signal, this.controller.signal]);
    const stream = await request('/api/event?types=session.text.delta', { signal: streamSignal });
    let streamed = false;
    const streamText = this.readText(stream, (delta) => {
      streamed = true;
      this.input.onText?.(delta);
    }).catch(() => undefined);
    try {
      await request(route + '/prompt', {
        body: {
          text: next.text,
          files: next.images.map((image) => ({ uri: `data:${image.mediaType};base64,${image.data}` })),
        },
      });
      await request(`/api/experimental/session/${id}/wait`, { body: {} });
      const reply = await latest();
      if (!reply || reply.id === previous?.id || reply.finish === 'error') {
        throw new Error('OpenCode did not finish an assistant reply');
      }
      out.text = reply.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('');
      out.usage.turns++;
      out.usage.inputTokens += reply.tokens?.input ?? 0;
      out.usage.outputTokens += reply.tokens?.output ?? 0;
      if (!streamed && out.text) this.input.onText?.(out.text);
    } finally {
      events.abort();
      await streamText;
    }
  }

  private async readText(stream: Response, onText: (delta: string) => void) {
    let pending = '';
    const decoder = new TextDecoder();
    for await (const chunk of stream.body!) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const event = textDelta.safeParse(JSON.parse(line.slice(5)));
        if (event.success && event.data.data.sessionID === this.claudeId) onText(event.data.data.delta);
      }
    }
  }

  say(text: string, images: Image[] = []) {
    if (this.closed || this.controller.signal.aborted) return false;
    this.queue.push({ text, images });
    return true;
  }

  async stop() {
    this.controller.abort();
    if (this.host && this.claudeId) {
      await this.host
        .request(`/api/session/${encodeURIComponent(this.claudeId)}/interrupt`, {
          body: {},
          signal: AbortSignal.timeout(1000),
        })
        .catch(() => undefined);
    }
  }
}
