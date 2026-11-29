import { constants } from 'node:fs';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { OLLAMA_URL } from '../../../shared';
import type { OpenCodeModel } from '../../domain/providers';
import { openCodeBinary, OpenCodeRequestError, startOpenCode } from './host';

const catalog = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      providerID: z.string().min(1),
      name: z.string(),
      enabled: z.boolean(),
      capabilities: z.object({ tools: z.boolean(), input: z.array(z.string()) }),
    }),
  ),
});

export async function discoverModels(
  request: Awaited<ReturnType<typeof startOpenCode>>['request'],
  signal: AbortSignal,
  ready: (models: OpenCodeModel[]) => boolean,
) {
  const discovery = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let models: OpenCodeModel[] = [];
  try {
    while (!discovery.aborted) {
      const { data } = catalog.parse(await (await request('/api/model', { signal: discovery })).json());
      models = data
        .filter(({ enabled, capabilities }) => enabled && capabilities.tools && capabilities.input.includes('text'))
        .map(({ id, providerID, name, capabilities }) => ({
          id: `${providerID}/${id}`,
          provider: providerID,
          name,
          vision: capabilities.input.includes('image'),
        }))
        .sort((a, b) => Number(b.provider === 'ollama') - Number(a.provider === 'ollama'));
      if (ready(models)) break;
      await delay(150, undefined, { signal: discovery });
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!discovery.aborted) throw error;
  }
  return models;
}

export async function openCodeCatalog(state: string, selected?: string, probe = false) {
  try {
    await access(openCodeBinary, constants.X_OK);
  } catch {
    return { ok: false, error: { code: 'connect.opencodeMissing' } } as const;
  }

  const dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
  let host: Awaited<ReturnType<typeof startOpenCode>> | undefined;
  try {
    const config = path.join(dir, 'opencode.json');
    await writeFile(config, JSON.stringify({ permissions: [{ action: '*', resource: '*', effect: 'deny' }] }));
    const signal = AbortSignal.timeout(probe ? 180_000 : 15_000);
    host = await startOpenCode(dir, path.join(state, 'data'), config, signal);
    // OpenCode registers installed Ollama models in the background.
    const waitForOllama =
      !selected &&
      (await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(1000) })
        .then(
          async (res) => res.ok && z.object({ models: z.array(z.unknown()) }).parse(await res.json()).models.length > 0,
        )
        .catch(() => false));
    const models = await discoverModels(host.request, signal, (models) =>
      selected
        ? models.some((model) => model.id === selected)
        : models.length > 0 && (!waitForOllama || models.some((model) => model.provider === 'ollama')),
    );
    const model = models.find(({ id }) => id === selected);
    if (selected && !model)
      return { ok: false, error: { code: 'connect.opencodeUnavailable', model: selected } } as const;
    if (!models.length) return { ok: false, error: { code: 'connect.opencodeNoModel' } } as const;
    if (probe && model) {
      const response = await host.request('/api/experimental/generate/text', {
        body: { prompt: 'Reply with just the word PONG.', model: openCodeModelRef(model.id) },
      });
      const { data } = z.object({ data: z.object({ text: z.string() }) }).parse(await response.json());
      if (!data.text.trim()) return { ok: false, error: { code: 'connect.opencodeFailed' } } as const;
    }
    return { ok: true, models } as const;
  } catch (error) {
    if (probe && error instanceof OpenCodeRequestError) {
      const detail = await new Response(error.detail).json().catch(() => null);
      if (error.status === 429 || detail?.reason === 'rate_limit')
        return { ok: false, error: { code: 'connect.opencodeRateLimit' } } as const;
    }
    return { ok: false, error: { code: 'connect.opencodeFailed' } } as const;
  } finally {
    await host?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

export function openCodeModelRef(model: string) {
  const slash = model.indexOf('/');
  if (slash < 1 || slash === model.length - 1) throw new Error(`Invalid OpenCode model: ${model}`);
  return { providerID: model.slice(0, slash), id: model.slice(slash + 1) };
}
