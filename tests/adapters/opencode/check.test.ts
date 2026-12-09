import { expect, test, vi } from 'vitest';
import { listModels, openCodeModelRef } from '../../../src/backend/adapters/opencode/check';

test('lists tool-capable text models across providers, local ones first', async () => {
  const model = (id: string, toolcall = true, text = true, image = false, status = 'active') => ({
    id,
    name: id,
    status,
    capabilities: { toolcall, input: { text, image, audio: false, video: false, pdf: false } },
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

  await expect(listModels(request, '?directory=w')).resolves.toEqual([
    { id: 'ollama/qwen', provider: 'ollama', name: 'qwen', vision: false },
    { id: 'opencode/team/vision', provider: 'opencode', name: 'team/vision', vision: true },
  ]);
  expect(request).toHaveBeenCalledWith('/config/providers?directory=w');
  expect(openCodeModelRef('opencode/team/vision')).toEqual({ providerID: 'opencode', modelID: 'team/vision' });
});
