import { expect, test, vi } from 'vitest';
import { discoverModels, openCodeModelRef } from '../../../src/backend/adapters/opencode/check';

test('lists enabled tool-capable models across providers and waits for the requested list', async () => {
  const model = (id: string, providerID: string, input: string[], tools = true, enabled = true) => ({
    id,
    providerID,
    name: id,
    enabled,
    capabilities: { tools, input },
  });
  const cloud = model('team/vision', 'opencode', ['text', 'image']);
  const local = model('qwen', 'ollama', ['text']);
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: [cloud] }))
    .mockResolvedValueOnce(
      Response.json({
        data: [
          cloud,
          local,
          model('disabled', 'opencode', ['text'], true, false),
          model('no-tools', 'ollama', ['text'], false),
          model('voice', 'other', ['audio']),
        ],
      }),
    );

  await expect(
    discoverModels(request, new AbortController().signal, (models) => models.some((m) => m.provider === 'ollama')),
  ).resolves.toEqual([
    { id: 'ollama/qwen', provider: 'ollama', name: 'qwen', vision: false },
    { id: 'opencode/team/vision', provider: 'opencode', name: 'team/vision', vision: true },
  ]);
  expect(openCodeModelRef('opencode/team/vision')).toEqual({ providerID: 'opencode', id: 'team/vision' });
});
