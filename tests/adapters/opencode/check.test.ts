import { pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import { openCodeShape, openCodeModelRef } from '../../../src/backend/adapters/opencode/api';

const wanted = [
  { id: 'ollama/qwen', provider: 'ollama', name: 'qwen', vision: false },
  {
    id: 'opencode/team/vision',
    provider: 'opencode',
    name: 'team/vision',
    vision: true,
  },
];

test('lists tool-capable text models across providers, local ones first, on OpenCode 1', async () => {
  const model = (id: string, toolcall = true, text = true, image = false, status = 'active') => ({
    id,
    name: id,
    status,
    capabilities: {
      toolcall,
      input: { text, image, audio: false, video: false, pdf: false },
    },
  });
  const request = vi.fn().mockResolvedValue(
    Response.json({
      providers: [
        {
          id: 'opencode',
          models: {
            'team/vision': model('team/vision', true, true, true),
            'no-tools': model('no-tools', false),
            voice: model('voice', true, false),
            old: model('old', true, true, false, 'deprecated'),
          },
        },
        { id: 'ollama', models: { qwen: model('qwen') } },
      ],
      default: {},
    }),
  );
  await expect(openCodeShape('1.18.33')!.connect(request, 'w').models()).resolves.toEqual(wanted);
  expect(request).toHaveBeenCalledWith('/config/providers?directory=w', undefined);
  expect(openCodeModelRef('opencode/team/vision')).toEqual({
    provider: 'opencode',
    model: 'team/vision',
  });
});

test('lists the same models on OpenCode 2, leaving out disabled ones', async () => {
  const model = (id: string, providerID: string, tools = true, input = ['text'], enabled = true) => ({
    id,
    providerID,
    name: id,
    enabled,
    capabilities: { tools, input },
  });
  const request = vi.fn().mockResolvedValue(
    Response.json({
      data: [
        model('team/vision', 'opencode', true, ['text', 'image']),
        model('no-tools', 'opencode', false),
        model('off', 'opencode', true, ['text'], false),
        model('qwen', 'ollama'),
      ],
    }),
  );
  await expect(openCodeShape('2.2.6')!.connect(request, 'w').models()).resolves.toEqual(wanted);
  expect(request).toHaveBeenCalledWith('/api/model?location[directory]=w', undefined);
  // A 2 past the checked one may bring tools that never ask
  expect(openCodeShape('2.3.0')).toBeNull();
  expect(openCodeShape('3.0.0')).toBeNull();
  expect(openCodeShape('1.17.9')).toBeNull();
  expect(openCodeShape('1.20.0')).toBeNull();
  expect(openCodeShape('1.19.6')).not.toBeNull();
});

test("names the user's plugins as they would know them, from either version's config", async () => {
  const specs = [
    'file:///home/u/.config/opencode/plugin/hello.js',
    'opencode-wakatime@1.2.0',
    ['@acme/guard@2', {}],
    'plain',
  ];
  const names = ['hello.js', 'opencode-wakatime', '@acme/guard', 'plain'];
  const v1 = vi.fn().mockResolvedValue(Response.json({ plugin: specs }));
  await expect(openCodeShape('1.18.33')!.connect(v1, 'w').plugins()).resolves.toEqual(names);
  const v2 = vi.fn().mockResolvedValue(
    Response.json([
      { type: 'document', info: { plugins: specs } },
      { type: 'directory', path: '/x' },
    ]),
  );
  await expect(openCodeShape('2.2.6')!.connect(v2, 'w').plugins()).resolves.toEqual(names);
});

test('a run asks about every tool and refuses the ones that would act past the crew; a catalog read offers none', () => {
  const v1 = openCodeShape('1.18.33')!;
  const servers = {
    app: { type: 'remote' as const, url: 'http://a' },
    notes: { type: 'local' as const, command: ['n'] },
  };
  const run = v1.config('P', servers, { guarded: ['app'], plugin: '/t/crew-gate.js' }) as Record<string, any>;
  expect(run.agent.crew.permission).toEqual({
    '*': 'ask',
    question: 'deny',
    plan_enter: 'deny',
    plan_exit: 'deny',
    task: 'deny',
    execute: 'deny',
    skill: 'deny',
    read: { '*': 'ask', 'mcp:*': 'deny' },
    bash: 'allow',
  });
  expect(run.plugin).toEqual([pathToFileURL('/t/crew-gate.js').href]);
  expect(run.experimental).toEqual({ continue_loop_on_deny: true });
  expect(run.mcp.app.timeout).toBeGreaterThan(60 * 60 * 1000);
  expect(run.mcp.notes.timeout).toBeUndefined();
  expect((v1.config('P', {}) as Record<string, any>).agent.crew.permission).toEqual({ '*': 'deny' });
  const v2 = openCodeShape('2.2.6')!;
  expect((v2.config('P', {}, { guarded: [] }) as Record<string, any>).agents.crew.permissions).toEqual([
    { action: '*', resource: '*', effect: 'deny' },
    ...['read', 'glob', 'grep', 'edit', 'webfetch', 'websearch'].map((action) => ({
      action,
      resource: '*',
      effect: 'ask',
    })),
  ]);
});

test("names the answers the user saved in OpenCode 2, which would come before the guard's", async () => {
  const request = vi
    .fn()
    .mockResolvedValue(
      Response.json({ data: [{ id: 'p', projectID: 'x', action: 'shell', resource: 'echo *', time: {} }] }),
    );
  await expect(openCodeShape('2.2.6')!.connect(request, 'w').saved!()).resolves.toEqual(['shell echo *']);
  expect(request).toHaveBeenCalledWith('/api/permission/saved?location[directory]=w', undefined);
});

test('counts every reply of a long turn, reading further back until the message before it', async () => {
  // 120 replies after the message the turn started from, newest last for 1 and first for 2
  const ids = Array.from({ length: 130 }, (_, n) => `m${String(n).padStart(3, '0')}`);
  const before = ids[9];
  const limitOf = (route: string) => Number(/limit=(\d+)/.exec(route)![1]);
  const v1 = vi.fn(async (route: string) => {
    if (route.startsWith('/session/status')) return Response.json({});
    const info = (id: string) => ({
      info: { id, role: 'assistant', time: { completed: 1 }, tokens: { input: 1, output: 2 } },
      parts: [],
    });
    return Response.json(ids.slice(-limitOf(route)).map(info));
  });
  expect(
    (await openCodeShape('1.18.33')!.connect(v1, 'w').turn('s', before, new AbortController().signal))?.tokens,
  ).toEqual({
    input: 120,
    output: 240,
  });
  const v2 = vi.fn(async (route: string) => {
    if (route.startsWith('/api/session/active')) return Response.json({ data: {} });
    const reply = (id: string) => ({ id, time: { completed: 1 }, tokens: { input: 1, output: 2 } });
    return Response.json({ data: [...ids].reverse().slice(0, limitOf(route)).map(reply) });
  });
  expect(
    (await openCodeShape('2.2.6')!.connect(v2, 'w').turn('s', before, new AbortController().signal))?.tokens,
  ).toEqual({
    input: 120,
    output: 240,
  });
});
