import { expect, test, vi } from 'vitest';

const host = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('../../../src/backend/adapters/opencode/host', async (real) => ({
  ...(await real<object>()),
  findOpenCode: async () => ({ binary: 'opencode', version: '1.18.0' }),
  prepareOpenCode: async () => {},
  startOpenCode: async () => ({ request: host.request, close: async () => {} }),
}));
vi.mock('../../../src/backend/adapters/opencode/mcp', async (real) => ({
  ...(await real<object>()),
  serveMcp: async (_i: unknown, _s: unknown, _r: unknown, gate: (body: object) => Promise<unknown>) => {
    void Promise.resolve().then(() => gate({ ready: true }));
    return { servers: {}, guarded: [], gate: { url: 'u', token: 't' }, close: async () => {} };
  },
}));

import { openCodeFailure, openCodeShape } from '../../../src/backend/adapters/opencode/api';
import { OpenCodeAgent } from '../../../src/backend/adapters/opencode/agent';

type Reply = { texts: string[]; error?: object };

// An OpenCode 1 server that streams these words and answers with these replies, or never ends the turn when there are none
function serve(stream: [part: string, delta: string][], replies: Reply[] | null) {
  const asked = { sent: false };
  const events = [
    ...[...new Set(stream.map(([id]) => id))].map((id) => ({
      type: 'message.part.updated',
      properties: { part: { id, sessionID: 's', type: 'text' } },
    })),
    ...stream.map(([partID, delta]) => ({
      type: 'message.part.delta',
      properties: { sessionID: 's', partID, field: 'text', delta },
    })),
    ...(replies ? [{ type: 'session.idle', properties: { sessionID: 's' } }] : []),
  ];
  host.request.mockImplementation(async (route: string, options?: { signal?: AbortSignal }) => {
    if (route.startsWith('/event'))
      return new Response(
        new ReadableStream({
          async start(c) {
            while (!asked.sent) await new Promise((r) => setTimeout(r, 5));
            for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n`));
            options?.signal?.addEventListener('abort', () => c.error(new Error('closed')));
          },
        }),
      );
    if (route.includes('/prompt_async')) asked.sent = true;
    const model = {
      id: 'm',
      name: 'm',
      capabilities: { toolcall: true, input: { text: true, image: false } },
    };
    const messages = !asked.sent
      ? []
      : (replies ?? []).map(({ texts, error }, n) => ({
          info: {
            id: `m${n + 1}`,
            role: 'assistant',
            time: { completed: 1 },
            error,
            tokens: { input: 3, output: 2 },
          },
          parts: texts.map((text) => ({ type: 'text', text })),
        }));
    const body = route.startsWith('/config/providers')
      ? { providers: [{ id: 'p', models: { m: model } }] }
      : route.startsWith('/session/status')
        ? { s: { type: replies ? 'idle' : 'busy' } }
        : route.includes('/message')
          ? messages
          : route.startsWith('/session?')
            ? { id: 's' }
            : route.startsWith('/permission') || route.startsWith('/experimental')
              ? []
              : {};
    return Response.json(body);
  });
}

const start = (on: { onReply?: (text: string) => void; onText?: (delta: string) => void }) =>
  new OpenCodeAgent('state', () => null).start({
    cwd: '.',
    model: 'p/m',
    system: '',
    canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
    ...on,
  });

test('every stretch of an answer over several replies is kept, as it was streamed', async () => {
  serve(
    [
      ['a', 'It lives in '],
      ['a', 'login.js.\n'],
      ['b', 'Noted.'],
    ],
    [{ texts: ['It lives in login.js.'] }, { texts: ['', 'Noted.'] }],
  );
  let streamed = '';
  const replies: string[] = [];
  const out = await start({ onReply: (r) => replies.push(r), onText: (d) => (streamed += d) }).run('where?');
  expect(out.status).toBe('done');
  expect(replies.map((r) => r.replace(/\n+/g, '|'))).toEqual(['It lives in login.js.|Noted.']);
  expect(streamed).toBe(replies[0]);
});

test('a refused reply is a failure with its cause and what was said, its tokens counted', async () => {
  serve(
    [['a', 'Let me look.']],
    [{ texts: ['Let me look.'], error: { name: 'APIError', data: { message: 'Overloaded', statusCode: 529 } } }],
  );
  const replies: string[] = [];
  const out = await start({ onReply: (r) => replies.push(r) }).run('go');
  expect(replies).toEqual([]);
  expect(out).toMatchObject({
    status: 'failed',
    cause: 'overloaded',
    text: 'Let me look.',
    error: 'OpenCode reply failed: Overloaded',
    usage: { inputTokens: 3, outputTokens: 2 },
  });
});

test('a stopped run hands over what it had said', async () => {
  serve([['a', 'First, the ']], null);
  const run = start({ onText: () => void setTimeout(() => void run.stop(), 0) });
  expect(await run.run('go')).toMatchObject({ status: 'stopped', text: 'First, the ' });
});

test("a provider's error names its cause where it says one, in either version's shape", () => {
  const why = (error: unknown) => openCodeFailure(error).why;
  expect(why({ name: 'ProviderAuthError', data: { providerID: 'x', message: 'no key' } })).toBe('key');
  expect(why({ name: 'APIError', data: { message: 'bad key', statusCode: 401 } })).toBe('key');
  expect(why({ name: 'APIError', data: { message: 'insufficient_quota', statusCode: 429 } })).toBe('billing');
  expect(why({ type: 'provider.rate-limit', message: 'slow down', status: 429 })).toBe('overloaded');
  expect(why({ name: 'UnknownError', data: { message: 'boom' } })).toBeUndefined();
});

test('OpenCode 2 parts the words before a tool call from those after it', () => {
  const read = openCodeShape('2.2.0')!
    .connect(async () => Response.json({}), '.')
    .reader();
  const say = (type: string, data: object = {}) => read({ type, data: { sessionID: 's', ...data } });
  const blocks = [
    say('session.text.delta', { delta: 'a' }),
    say('session.updated'),
    say('session.text.delta', { delta: 'b' }),
    say('session.tool.called'),
    say('session.text.delta', { delta: 'c' }),
  ].flatMap((e) => (e?.kind === 'text' ? [e.block] : []));
  expect(blocks[0]).toBe(blocks[1]);
  expect(blocks[2]).not.toBe(blocks[1]);
});
