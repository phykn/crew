import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeAgent, envWith, Inbox, runnable, type Sdk } from '../../../src/backend/adapters/claude/agent';

test('a closed inbox refuses a line, so 통역 is told it in a new run instead of losing it', () => {
  const inbox = new Inbox();
  inbox.close();
  expect(inbox.push('늦은 보고')).toBe(false);
});

// A query stand-in that records its options and answers who it runs as
const account = (info: Record<string, string>) => {
  const seen: { options?: Options; closed?: boolean } = {};
  const sdk = {
    query: ({ options }: { options: Options }) => {
      seen.options = options;
      return { accountInfo: async () => info, close: () => (seen.closed = true) };
    },
  } as unknown as Sdk;
  return { seen, sdk: async () => sdk };
};

test("the subscription's check reads whose Claude login and plan the computer runs on, with no key, and closes the session", async () => {
  const { seen, sdk } = account({ email: 'me@example.com', tokenSource: 'claude.ai', subscriptionType: 'max' });
  expect(await new ClaudeAgent(sdk, () => null).check(null)).toEqual({ ok: true, who: 'me@example.com', plan: 'max' });
  expect(seen.closed).toBe(true);
  expect(seen.options!.env!.ANTHROPIC_API_KEY).toBeUndefined();
});

test('a packaged app hands the SDK the Claude Code it carries, and one run from source leaves the SDK to find its own', async () => {
  const { seen, sdk } = account({ email: 'me@example.com', tokenSource: 'claude.ai' });
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-'));
  const program = path.join(resources, 'claude', process.platform === 'win32' ? 'claude.exe' : 'claude');
  const electron = process as { resourcesPath?: string };
  electron.resourcesPath = resources;
  try {
    await new ClaudeAgent(sdk, () => null).check(null);
    expect(seen.options!.pathToClaudeCodeExecutable).toBeUndefined();
    fs.mkdirSync(path.dirname(program));
    fs.writeFileSync(program, '');
    await new ClaudeAgent(sdk, () => null).check(null);
    expect(seen.options!.pathToClaudeCodeExecutable).toBe(program);
  } finally {
    delete electron.resourcesPath;
    fs.rmSync(resources, { recursive: true });
  }
});

test('no login on the computer is reported as not connected', async () => {
  const { sdk } = account({ tokenSource: 'none' });
  expect(await new ClaudeAgent(sdk, () => null).check(null)).toEqual({
    ok: false,
    error: { code: 'account.noLogin' },
  });
});

test('a run on the subscription drops a key it inherited, and a run on the API carries the saved one', () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-from-the-shell';
  try {
    expect(envWith(null).ANTHROPIC_API_KEY).toBeUndefined();
    expect(envWith('sk-ant-saved').ANTHROPIC_API_KEY).toBe('sk-ant-saved');
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test("the API's check asks Anthropic whether the key is right", async () => {
  const { sdk } = account({});
  const fetched: [string, RequestInit][] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    fetched.push([url, init]);
    return new Response('{}', { status: 401 });
  });
  expect(await new ClaudeAgent(sdk, () => null).check('sk-ant-wrong')).toEqual({
    ok: false,
    error: { code: 'account.badKey' },
  });
  expect((fetched[0][1].headers as Record<string, string>)['x-api-key']).toBe('sk-ant-wrong');
  vi.unstubAllGlobals();
});

test('starts a .cmd shim through cmd on Windows, and a run with no servers on any platform', () => {
  const servers = {
    a: { command: 'npx', args: ['x'] },
    b: { command: 'C:\\s.exe' },
    c: { type: 'http' as const, url: 'u' },
  };
  expect(runnable(servers, 'win32')).toEqual({
    a: { command: 'cmd', args: ['/c', 'npx', 'x'] },
    b: { command: 'C:\\s.exe' },
    c: { type: 'http', url: 'u' },
  });
  expect(runnable(servers, 'darwin')).toBe(servers);
  expect(runnable(undefined, 'win32')).toBeUndefined();
});

test('every tool call is told as it is made, a read-only one that the guard never sees included', async () => {
  const use = (name: string, input: object) => ({ type: 'tool_use', id: name, name, input });
  const sdk = {
    query: () =>
      (async function* () {
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'a' }, use('Read', { file_path: 'a.ts' })] },
        };
        yield { type: 'result', subtype: 'success', result: 'done', num_turns: 1, total_cost_usd: 0, modelUsage: {} };
      })(),
  } as unknown as Sdk;
  const seen: unknown[] = [];
  const run = new ClaudeAgent(
    async () => sdk,
    () => null,
  ).start({
    cwd: '.',
    model: 'sonnet',
    system: '',
    canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
    onTool: (...call) => seen.push(call),
  });
  expect((await run.run('go')).text).toBe('done');
  expect(seen).toEqual([['Read', { file_path: 'a.ts' }]]);
});

// A run on messages in the SDK's own shape; after an error result the SDK throws its words once more, as the program leaves
async function told(messages: object[], o: { key?: string; throws?: string; stopAt?: number; resume?: string } = {}) {
  const replies: string[] = [];
  let streamed = '';
  const sdk = {
    query: ({ prompt }: { prompt: AsyncIterable<SDKUserMessage> }) =>
      Object.assign(
        (async function* () {
          await prompt[Symbol.asyncIterator]().next();
          for (const [n, m] of messages.entries()) {
            if (n === o.stopAt) void run.stop();
            yield m;
          }
          if (o.throws) throw new Error(o.throws);
        })(),
        { interrupt: async () => {} },
      ),
  } as unknown as Sdk;
  const run = new ClaudeAgent(
    async () => sdk,
    () => o.key ?? null,
  ).start({
    cwd: '.',
    model: 'sonnet',
    system: '',
    resume: o.resume,
    canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
    onReply: (text) => replies.push(text),
    onText: (delta) => (streamed += delta),
  });
  return { out: await run.run('go'), replies, streamed };
}
const top = { parent_tool_use_id: null };
const start = { type: 'stream_event', ...top, event: { type: 'content_block_start', content_block: { type: 'text' } } };
const delta = (text: string) => ({
  type: 'stream_event',
  ...top,
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
});
const said = (text: string, more: object = {}) => ({
  type: 'assistant',
  ...top,
  uuid: text,
  message: { content: [{ type: 'text', text }] },
  ...more,
});
const block = (text: string) => [start, delta(text.slice(0, 2)), delta(text.slice(2)), said(text)];
const result = (text: string, more: object = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: text,
  num_turns: 1,
  total_cost_usd: 0,
  modelUsage: {},
  ...more,
});
const refusal = (text: string, error: string | undefined, status: number | null, before: object[] = []) =>
  told([...before, said(text, { error }), result(text, { is_error: true, api_error_status: status })], {
    throws: `Claude Code returned an error result: ${text}`,
  });

test.each([
  ['Not logged in · Please run /login', 'authentication_failed', null, 'login'],
  ['Credit balance is too low', 'billing_error', 400, 'billing'],
  ['API Error: 529 Overloaded', 'overloaded', 529, 'overloaded'],
  ['API Error: Repeated 529 Overloaded errors', 'rate_limit', 529, 'overloaded'],
  ['API Error: 500', 'server_error', 500, 'overloaded'],
  ['Prompt is too long', 'invalid_request', 400, undefined],
])(
  'an error the service answers with, "%s", is a failure with its cause and never an answer',
  async (text, label, status, cause) => {
    const { out, replies, streamed } = await refusal(text, label, status);
    expect(out).toMatchObject({ status: 'failed', error: text, text: '' });
    expect(out.cause).toBe(cause);
    expect([replies, streamed]).toEqual([[], '']);
  },
);

test('a refused login is the key when the run carries one', async () => {
  const text = 'Invalid API key';
  const { out } = await told(
    [said(text, { error: 'authentication_failed' }), result(text, { is_error: true, api_error_status: 401 })],
    { key: 'sk-ant-test', throws: text },
  );
  expect(out).toMatchObject({ status: 'failed', cause: 'key', error: text });
});

const limitEvent = (more: object = {}) => ({
  type: 'rate_limit_event',
  rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_000, ...more },
});

test('a usage limit stays one, with when it lifts, though the SDK throws after it', async () => {
  const { out } = await refusal("You've hit your limit", 'rate_limit', 429, [limitEvent()]);
  expect(out).toMatchObject({ status: 'limit', until: 1_800_000_000_000 });
  expect(out.cause).toBeUndefined();
});

test('a refusal the plan serves from extra usage is an answer, not a limit', async () => {
  const { out, replies } = await told([
    limitEvent({ overageStatus: 'allowed' }),
    ...block('답입니다'),
    result('답입니다'),
  ]);
  expect([out.status, replies]).toEqual(['done', ['답입니다']]);
});

test('every block of an answer is kept, streamed with the same blank line between them as it is saved with', async () => {
  const use = {
    type: 'assistant',
    ...top,
    message: { content: [{ type: 'tool_use', id: '1', name: 'Read', input: {} }] },
  };
  const { out, replies, streamed } = await told([
    ...block('로그인은 src/login.js에 있습니다.'),
    use,
    ...block('  '),
    ...block('적어 두었습니다.'),
    result('적어 두었습니다.'),
  ]);
  expect(replies).toEqual(['로그인은 src/login.js에 있습니다.\n\n적어 두었습니다.']);
  expect(streamed).toBe(replies[0]);
  expect(out.text).toBe(replies[0]);
});

test('a stopped run hands over what it had said, the block still streaming included', async () => {
  const ended = { ...result(''), subtype: 'error_during_execution', is_error: true, errors: ['aborted'] };
  const { out, replies } = await told([...block('먼저 볼 것은'), start, delta('이 파일'), ended], {
    stopAt: 6,
    throws: 'aborted',
  });
  expect(replies).toEqual([]);
  expect(out).toMatchObject({ status: 'stopped', text: '먼저 볼 것은\n\n이 파일' });
  expect(out.error).toBeUndefined();
});

test('a run cut before its result fails with what was said, and one cut after it keeps its answer', async () => {
  const cut = await told(block('반쯤'), { throws: 'Claude Code process exited with code 1' });
  expect(cut.out).toMatchObject({ status: 'failed', text: '반쯤', error: 'Claude Code process exited with code 1' });
  const after = await told([...block('끝'), result('끝')], { throws: 'Claude Code process exited with code 1' });
  expect(after.out).toMatchObject({ status: 'done', text: '끝' });
});

test('a session Claude Code has cleared away is told as lost, so the next run starts afresh with what happened', async () => {
  const gone = 'No conversation found with session ID: abc';
  const { out } = await told([], { resume: 'abc', throws: gone });
  expect(out).toMatchObject({ status: 'failed', lost: true });
  expect((await told([], { throws: 'odd', resume: 'abc' })).out.lost).toBeUndefined();
});
