import type {
  CanUseTool,
  McpServerConfig,
  ModelUsage,
  Options,
  Query,
  SDKAssistantMessageError,
  SDKMessage,
  SDKRateLimitInfo,
  SDKResultMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Image } from '../../../shared';
import type { Agent, AgentInput, AgentRun } from '../../app/ports';
import { type Cause, causeOf } from '../../domain/failure';
import type { RunOutput } from '../../domain/records';
import type { Account } from '../../domain/providers';
import { Words } from '../words';

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;
// The parts of the SDK the app uses; tests hand in stand-ins with the same shape
export type Sdk = {
  query: QueryFn;
  tool: typeof import('@anthropic-ai/claude-agent-sdk').tool;
  createSdkMcpServer: typeof import('@anthropic-ai/claude-agent-sdk').createSdkMcpServer;
};

// Messages for a running agent: the first prompt, then anything said to it while it works
export class Inbox implements AsyncIterable<SDKUserMessage> {
  queue: { text: string; images: Image[] }[] = [];
  // Every line taken in; the SDK may read ahead, so the queue alone cannot say how many are still to be answered
  taken = 0;
  wake: (() => void) | null = null;
  closed = false;

  // A closed inbox is never read again, so a line pushed then would be lost
  push(text: string, images: Image[] = []) {
    if (this.closed) return false;
    this.taken++;
    this.queue.push({ text, images });
    this.wake?.();
    return true;
  }

  close() {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator]() {
    while (true) {
      while (this.queue.length) {
        const { text, images } = this.queue.shift()!;
        yield {
          type: 'user',
          message: { role: 'user', content: content(text, images) },
          parent_tool_use_id: null,
        } as SDKUserMessage;
      }
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

// Plain text alone, or the pictures then the words; an empty text block is refused, so a picture may go alone
function content(text: string, images: Image[]) {
  if (!images.length) return text;
  return [
    ...images.map((i) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: i.mediaType, data: i.data },
    })),
    ...(text ? [{ type: 'text' as const, text }] : []),
  ];
}

// Runs agents through the Claude Agent SDK, loaded on the first run
export class ClaudeAgent implements Agent {
  constructor(
    private sdk: () => Promise<Sdk>,
    private key: () => string | null,
  ) {}

  start(input: AgentInput) {
    return new ClaudeRun(this.sdk, input, envWith(this.key()));
  }

  async check(key: string | null): Promise<Account> {
    try {
      // How long a connection check waits for the service before calling it unreachable
      return await within(20_000, key ? checkKey(key) : this.checkLogin());
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      // Claude Code on Windows runs its commands in Git Bash and will not start without it
      if (process.platform === 'win32' && /git[- ]?bash|bash\.exe/i.test(text))
        return { ok: false, error: { code: 'account.gitBash' } };
      return { ok: false, error: { code: 'account.other', text } };
    }
  }

  // A session that is never given a prompt is enough for Claude Code to say whose login it runs on, and costs nothing
  async checkLogin(): Promise<Account> {
    const { query } = await this.sdk();
    const q = query({
      prompt: silence(),
      options: { settingSources: [], env: envWith(null), pathToClaudeCodeExecutable: carriedClaude() },
    });
    try {
      const info = await q.accountInfo();
      const who = info.email ?? info.organization ?? '';
      if (!who && (!info.tokenSource || info.tokenSource === 'none'))
        return { ok: false, error: { code: 'account.noLogin' } };
      return { ok: true, who, plan: info.subscriptionType };
    } finally {
      q.close();
    }
  }
}

// The Claude Code a package carries, whose SDK has no node_modules to find one in; undefined leaves the finding to the SDK
export function carriedClaude(platform = process.platform) {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const file = resources && path.join(resources, 'claude', platform === 'win32' ? 'claude.exe' : 'claude');
  return file && existsSync(file) ? file : undefined;
}

// Claude Code prefers a key in its environment to the login, so a run on the subscription drops any key it inherited
export function envWith(key: string | null) {
  const env = { ...process.env } as Record<string, string>;
  delete env.ANTHROPIC_API_KEY;
  if (key) env.ANTHROPIC_API_KEY = key;
  // The guard reads every command from the project folder, so a cd must not last into the next one
  env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR = '1';
  return env;
}

// Listing the models is the cheapest call that proves a key: it spends no tokens
async function checkKey(key: string): Promise<Account> {
  const res = await fetch('https://api.anthropic.com/v1/models?limit=1', {
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
  });
  if (res.ok) return { ok: true, who: '' };
  return {
    ok: false,
    error: res.status === 401 ? { code: 'account.badKey' } : { code: 'account.status', status: res.status },
  };
}

// A prompt that never comes, so the session starts and waits without asking the model anything
function silence(): AsyncIterable<SDKUserMessage> {
  return { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }) };
}

function within(ms: number, work: Promise<Account>) {
  return Promise.race([
    work,
    new Promise<Account>((done) => setTimeout(() => done({ ok: false, error: { code: 'account.noAnswer' } }), ms)),
  ]);
}

// One agent's turn, from the first prompt to its result; the inbox may grow while it runs
class ClaudeRun implements AgentRun {
  inbox = new Inbox();
  query: Query | null = null;
  stopped = false;
  // The Claude session this run is on, known from the start when resumed and from init otherwise
  sessionRef: string | null;
  private words: Words;
  // What the service said against the turn under way: the label on its error, and the limit it refused the request for
  private label?: SDKAssistantMessageError;
  private refused?: SDKRateLimitInfo;
  // Whether the last turn has come to its result, so an error after that is only the program closing
  private settled = false;

  constructor(
    private sdk: () => Promise<Sdk>,
    public input: AgentInput,
    private env: Record<string, string>,
  ) {
    this.sessionRef = input.fork ? null : (input.resume ?? null);
    this.words = new Words(input.onText);
  }

  get model() {
    return this.input.model;
  }

  async run(prompt: string, images: Image[] = []): Promise<RunOutput> {
    const { input } = this;
    this.inbox.push(prompt, images);
    let out: RunOutput = {
      sessionRef: input.resume ?? null,
      text: '',
      status: 'failed',
      usage: { turns: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 },
    };
    try {
      const { query } = await this.sdk();
      if (this.stopped) return { ...out, sessionRef: this.sessionRef, status: 'stopped' };
      this.query = query({
        prompt: this.inbox,
        options: {
          cwd: input.cwd,
          env: this.env,
          pathToClaudeCodeExecutable: carriedClaude(),
          model: input.model,
          resume: input.resume ?? undefined,
          forkSession: input.fork,
          systemPrompt: input.system,
          // No tool is pre-allowed and the mode asks, so every call that is not read-only reaches the guard
          canUseTool: input.canUseTool as CanUseTool,
          permissionMode: 'default',
          mcpServers: runnable(input.mcpServers as Record<string, McpServerConfig> | undefined),
          mcpServersDelivery: 'initialize',
          // The project's own CLAUDE.md and settings apply; the user's personal ones do not leak into the crew
          settingSources: ['project'],
          includePartialMessages: true,
          outputFormat: input.schema ? { type: 'json_schema', schema: input.schema } : undefined,
        },
      });
      let answered = 0;
      for await (const msg of this.query) {
        out = this.read(msg, out);
        if (msg.type !== 'result') continue;
        answered++;
        if (out.status === 'done') {
          // Claude Code folds lines said mid-turn into the turn, so its own count of those left says more than ours
          const left = msg.queued_turn_count ?? this.inbox.taken - answered;
          this.input.onReply?.(out.text, this.inbox.queue.length > 0 || left > 0);
          this.words.clear();
        }
        // The inbox stays open while the agent works, so more can be said to it; a result with nothing queued ends the run
        if (this.inbox.queue.length === 0) this.inbox.close();
      }
    } catch (err) {
      // After an error result the SDK throws its words again as its own, which would hide what the result said
      if (!this.settled || (out.status === 'done' && !this.inbox.closed))
        out = { ...out, ...this.failed(err instanceof Error ? err.message : String(err)) };
    }
    // A stop makes the SDK throw an abort error; it says nothing the stopped status does not
    if (this.stopped) out = { ...out, status: 'stopped', error: undefined, cause: undefined, until: undefined };
    if (out.status === 'done') return out;
    // Claude Code clears old sessions away on its own
    const lost = !!input.resume && !!out.error?.includes('No conversation found with session ID');
    return { ...out, text: this.words.text, ...(lost ? { lost } : {}) };
  }

  read(msg: SDKMessage, out: RunOutput): RunOutput {
    if (msg.type === 'system' && msg.subtype === 'init') {
      this.sessionRef = msg.session_id;
      return { ...out, sessionRef: msg.session_id };
    }
    if (msg.type === 'stream_event') {
      const ev = msg.event;
      if (msg.parent_tool_use_id !== null) return out;
      this.settled = false;
      if (ev.type === 'content_block_start' && ev.content_block.type === 'text') this.words.restart();
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') this.words.add(ev.delta.text);
      return out;
    }
    if (msg.type === 'assistant') {
      const own = msg.parent_tool_use_id === null;
      if (own) this.settled = false;
      if (own && msg.error) this.label = msg.error;
      // After a refusal Claude Code answers again and names the messages the new ones replace
      if (msg.supersedes) this.words.drop((b) => !!b.id && (msg.supersedes as string[]).includes(b.id));
      for (const part of msg.message.content)
        if (part.type === 'tool_use') this.input.onTool?.(part.name, part.input as Record<string, unknown>);
        // The words of an error are the run's failure, not something the agent said
        else if (part.type === 'text' && own && !msg.error) this.words.settle(part.text, msg.uuid);
      return out;
    }
    // A plan may still serve a refused request out of extra usage, so only a request that fails has met the limit
    if (msg.type === 'rate_limit_event') {
      this.refused = msg.rate_limit_info.status === 'rejected' ? msg.rate_limit_info : undefined;
      return out;
    }
    if (msg.type !== 'result') return out;
    this.settled = true;
    out = {
      ...out,
      usage: {
        turns: msg.num_turns,
        inputTokens: sumUsage(msg.modelUsage, 'inputTokens'),
        outputTokens: sumUsage(msg.modelUsage, 'outputTokens'),
        costUsd: msg.total_cost_usd,
      },
    };
    if (msg.subtype === 'success' && !msg.is_error) {
      this.label = undefined;
      this.refused = undefined;
      return {
        ...out,
        text: this.words.text || msg.result,
        status: 'done',
        structured: msg.structured_output,
        error: undefined,
        cause: undefined,
        until: undefined,
      };
    }
    const said = msg.subtype === 'success' ? msg.result : msg.errors.join('\n') || msg.subtype;
    this.words.drop((b) => b.text === said);
    return { ...out, ...this.failed(said, msg) };
  }

  // How a request the service turned down ends the run: at the usage limit, or failed with its cause
  private failed(error: string, msg?: SDKResultMessage): Pick<RunOutput, 'status' | 'error' | 'cause' | 'until'> {
    const status = msg?.subtype === 'success' ? msg.api_error_status : undefined;
    const { label, refused } = this;
    if (refused && (label === 'rate_limit' || status === 429 || (!label && !status)))
      return { status: 'limit', error, cause: undefined, until: refused.resetsAt && refused.resetsAt * 1000 };
    return { status: 'failed', error, cause: this.cause(status), until: undefined };
  }

  private cause(status: number | null | undefined): Cause | undefined {
    const keyed = !!this.env.ANTHROPIC_API_KEY;
    if (this.label === 'authentication_failed') return keyed ? 'key' : 'login';
    if (this.label === 'billing_error') return 'billing';
    // A busy service may be labelled a rate limit too; the plan's own limit comes with a refusal, read above
    if (['overloaded', 'rate_limit', 'server_error'].includes(this.label ?? '')) return 'overloaded';
    return causeOf(status, keyed);
  }

  say(text: string, images: Image[] = []) {
    return this.inbox.push(text, images);
  }

  async stop() {
    this.stopped = true;
    this.inbox.close();
    await this.query?.interrupt();
  }
}

function sumUsage(models: Record<string, ModelUsage>, key: 'inputTokens' | 'outputTokens') {
  // Cache reads and writes count as input: they are what the model read
  return Object.values(models).reduce((n, m) => {
    const extra = key === 'inputTokens' ? m.cacheReadInputTokens + m.cacheCreationInputTokens : 0;
    return n + m[key] + extra;
  }, 0);
}

// The SDK is a large ES module, left as its own file (vite.main.config.mts) and read on the first run
export async function loadSdk(): Promise<Sdk> {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  return { query: sdk.query as QueryFn, tool: sdk.tool, createSdkMcpServer: sdk.createSdkMcpServer };
}

// Claude Code on Windows starts a server's command without a shell, which cannot run npx and other .cmd shims
export function runnable(servers: Record<string, McpServerConfig> | undefined, platform = process.platform) {
  if (!servers || platform !== 'win32') return servers;
  return Object.fromEntries(
    Object.entries(servers).map(([name, server]) => {
      if (!('command' in server) || /\.(exe|com)$/i.test(server.command)) return [name, server];
      return [name, { ...server, command: 'cmd', args: ['/c', server.command, ...(server.args ?? [])] }];
    }),
  );
}
