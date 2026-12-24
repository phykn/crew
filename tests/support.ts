import { z } from 'zod';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { QueryFn, Sdk } from '../src/backend/adapters/claude/agent';
import type { Feed, Paths } from '../src/backend/app/ports';
import { wire } from '../src/backend/wire';
import type { Crew } from '../src/backend/domain/crew';
import { loadCrew } from '../src/backend/adapters/files/crew';
import { keyIn } from '../src/backend/adapters/claude/script';
import { NAMES, say } from '../src/frontend/locale';
import type { Event } from '../src/backend/domain/records';
import { Store } from '../src/backend/adapters/sqlite/store';

export const CREW_DIR = path.resolve(__dirname, '../crew');
export const CREW = loadCrew(CREW_DIR);
CREW.useNames(NAMES);

// A scratch record and project folder per test, so tests never touch real data
export function makeScratch(files: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-test-'));
  const project = path.join(dir, 'demo');
  fs.mkdirSync(project);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(project, name), text);
  return {
    db: path.join(dir, 'crew.db'),
    project,
    paths: { output: path.join(dir, 'output'), protected: [path.join(dir, 'crew.db')] },
  };
}

export function openScratch(files?: Record<string, string>) {
  const scratch = makeScratch(files);
  return { ...scratch, store: new Store(scratch.db) };
}

// Saved keys kept in memory, as the window's encrypted store keeps them on disk
export class MemorySecrets {
  saved = new Map<string, string>();
  read(name: string) {
    return this.saved.get(name) ?? null;
  }
  write(name: string, value: string) {
    this.saved.set(name, value);
  }
  remove(name: string) {
    this.saved.delete(name);
  }
}

// A chat on a scratch record with one project, its crew, and a session, its members answering from the scripts
// An SDK that cannot be loaded, as when its package or binary is missing
export const broken = async (): Promise<Sdk> => {
  throw new Error('SDK를 불러오지 못함');
};

export function openChat(
  scripts: Record<string, Turn[]> = {},
  o: { files?: Record<string, string>; emit?: Feed; crew?: Crew; sdk?: () => Promise<Sdk> } = {},
) {
  const scratch = openScratch(o.files);
  const fake = fakeCrew(scripts);
  const chat = wire({
    records: scratch.store,
    secrets: new MemorySecrets(),
    sdk: o.sdk ?? (async () => fake.sdk),
    crew: o.crew ?? CREW,
    emit: o.emit ?? (() => {}),
    paths: scratch.paths,
  });
  const p = scratch.store.addProject(scratch.project);
  chat.members.seed(p.id);
  return { ...scratch, fake, chat, p, s: scratch.store.createSession(p.id) };
}

// The same record opened again after a restart, as the app starts: work cut off is stopped for the user to resume
export function reopenChat(scratch: { db: string; paths: Paths }, scripts: Record<string, Turn[]> = {}) {
  const store = new Store(scratch.db);
  store.recoverInterrupted();
  const fake = fakeCrew(scripts);
  return {
    store,
    fake,
    chat: wire({
      records: store,
      secrets: new MemorySecrets(),
      sdk: async () => fake.sdk,
      crew: CREW,
      emit: () => {},
      paths: scratch.paths,
    }),
  };
}

// A session's runs and agent sessions as the record holds them; the app itself reads them only as totals
export function recordedRuns(store: Store, sessionId: number) {
  return store.db
    .prepare(
      `SELECT r.model, r.status, r.cost_usd AS costUsd, r.error FROM runs r
       JOIN agent_sessions a ON a.id = r.agent_session_id WHERE a.session_id = ? ORDER BY r.id`,
    )
    .all(sessionId) as { model: string; status: string; costUsd: number; error: string | null }[];
}

export function recordedAgents(store: Store, sessionId: number) {
  return store.db
    .prepare(
      `SELECT m.key, a.claude_id AS sessionRef FROM agent_sessions a
       JOIN members m ON m.id = a.member_id WHERE a.session_id = ? ORDER BY a.id`,
    )
    .all(sessionId) as { key: string; sessionRef: string | null }[];
}

// A turn may hold its answer back, as a long real step does
export type Turn = (prompt: string, options: Options) => SDKMessage[] | Promise<SDKMessage[]>;

// A turn that never answers, for a member that should stay at work
export const never: Turn = () => new Promise(() => {});

// Stands in for the SDK with one script per role, picked by the role named in the system prompt
export function fakeCrew(scripts: Record<string, Turn[]>) {
  const calls: { role: string; prompt: string; options: Options }[] = [];
  const query: QueryFn = ({ prompt, options }) => {
    const key = keyIn(options.systemPrompt);
    const role = NAMES.roles[key] ?? key;
    // An interrupt ends the turn under way, as the real SDK does
    let cut = () => {};
    const cutOff = new Promise<SDKMessage[]>((resolve) => (cut = () => resolve([])));
    async function* run() {
      let error: string | undefined;
      for await (const msg of prompt as AsyncIterable<SDKUserMessage>) {
        const { content } = msg.message;
        // A picture shows as its type, so a test can see it reached the run in order with the words
        const text =
          typeof content === 'string'
            ? content
            : content.map((b) => (b.type === 'text' ? b.text : `[${b.type}]`)).join('\n');
        // 지휘's judgment reads from its own script, 감독, and passes when none is given
        const judging = key === 'conductor' && text.includes('Your step: judge.');
        calls.push({ role: judging ? '감독' : role, prompt: text, options });
        const turn = judging ? (scripts.감독?.shift() ?? judges('done')) : scripts[role]?.shift();
        if (!turn) throw new Error(`no scripted turn left for ${role}`);
        for (const msg of await Promise.race([turn(text, options), cutOff])) {
          if (msg.type === 'result' && msg.is_error)
            error = msg.subtype === 'success' ? msg.result : msg.errors.join('; ');
          else if (msg.type !== 'rate_limit_event') error = undefined;
          yield msg;
        }
      }
      // The program leaves with an error after one, which the real SDK throws once every message is read
      if (error) throw new Error(`Claude Code returned an error result: ${error}`);
    }
    return Object.assign(run(), { interrupt: async () => cut() }) as unknown as ReturnType<QueryFn>;
  };
  // The app's own tools are kept by name so a scripted turn can call them as the model would
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const sdk = {
    query,
    tool: (
      name: string,
      _d: string,
      shape: z.ZodRawShape,
      handler: (a: Record<string, unknown>) => Promise<unknown>,
    ) => {
      tools.set(name, async (a) => handler(z.object(shape).parse(a)));
      return { name };
    },
    createSdkMcpServer: (o: { name: string }) => ({ type: 'sdk', name: o.name }),
  } as unknown as Sdk;
  return { calls, sdk, tools };
}

export function reply(text: string, sessionId = 'claude-1', structured?: unknown): Turn {
  return (_prompt, options) =>
    [
      { type: 'system', subtype: 'init', session_id: sessionId, model: options.model },
      {
        type: 'stream_event',
        parent_tool_use_id: null,
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      },
      {
        type: 'result',
        subtype: 'success',
        result: text,
        structured_output: structured,
        num_turns: 1,
        total_cost_usd: 0.01,
        modelUsage: {
          [options.model!]: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
        },
      },
    ] as unknown as SDKMessage[];
}

// A request the service turns down, as the SDK tells it: the error as an assistant message and as the result, after a
// refusal when it is the plan's limit; the fake then throws, as the real one does
export function fails(
  text: string,
  o: { error?: string; status?: number; resetsAt?: number; refused?: boolean; said?: string } = {},
): Turn {
  return (_prompt, options) =>
    [
      { type: 'system', subtype: 'init', session_id: 'claude-failed', model: options.model },
      ...(o.said
        ? [{ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: o.said }] } }]
        : []),
      ...(o.refused
        ? [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: o.resetsAt } }]
        : []),
      { type: 'assistant', parent_tool_use_id: null, error: o.error, message: { content: [{ type: 'text', text }] } },
      {
        type: 'result',
        subtype: 'success',
        is_error: true,
        api_error_status: o.status ?? null,
        result: text,
        num_turns: 1,
        total_cost_usd: 0,
        modelUsage: {},
      },
    ] as unknown as SDKMessage[];
}
export const limited = (resetsAt?: number) =>
  fails("You've hit your limit", { error: 'rate_limit', status: 429, refused: true, resetsAt });

// 지휘's answer to a task's assign step
export function assigns(sessionId: string, a: Record<string, unknown>): Turn {
  return reply('배정', sessionId, { summary: '배정', body: '', ...a });
}

// 지휘's judgment once every step holds
export function judges(decision: string, more: Record<string, unknown> = {}, sessionId = 'claude-plan'): Turn {
  return reply('감독', sessionId, { summary: '감독', body: '', decision, ...more });
}

export function handback(sessionId: string, hb: Record<string, unknown>): Turn {
  return reply(String(hb.summary), sessionId, { body: '', points: [], files: [], checks: [], ...hb });
}

// The text of an in-process tool's answer
export async function toolText(fake: ReturnType<typeof fakeCrew>, name: string, args: Record<string, unknown>) {
  const out = (await fake.tools.get(name)!(args)) as { content: { text: string }[] };
  return out.content[0].text;
}

// A log line as the window words it
export const words = (e: Event) => say(e.say);
