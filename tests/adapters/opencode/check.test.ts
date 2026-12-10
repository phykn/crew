import { expect, test, vi } from 'vitest';
import { openCodeApi, openCodeModelRef } from '../../../src/backend/adapters/opencode/api';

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
  await expect(openCodeApi('1.18.33', request, 'w')!.models()).resolves.toEqual(wanted);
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
  await expect(openCodeApi('2.2.6', request, 'w')!.models()).resolves.toEqual(wanted);
  expect(request).toHaveBeenCalledWith('/api/model?location[directory]=w', undefined);
  expect(openCodeApi('3.0.0', request, 'w')).toBeNull();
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
  await expect(openCodeApi('1.18.33', v1, 'w')!.plugins()).resolves.toEqual(names);
  const v2 = vi.fn().mockResolvedValue(
    Response.json([
      { type: 'document', info: { plugins: specs } },
      { type: 'directory', path: '/x' },
    ]),
  );
  await expect(openCodeApi('2.2.6', v2, 'w')!.plugins()).resolves.toEqual(names);
});
