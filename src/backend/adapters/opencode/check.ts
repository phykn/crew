import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { OpenCodeCatalog, OpenCodeModel } from '../../domain/providers';
import {
  findOpenCode,
  type OpenCodeHost,
  OpenCodeRequestError,
  openCodeVersion,
  prepareOpenCode,
  sharedProviders,
  startOpenCode,
  clearDir,
} from './host';

const catalog = z.object({
  providers: z.array(
    z.object({
      id: z.string().min(1),
      models: z.record(
        z.string(),
        z.object({
          id: z.string().min(1),
          name: z.string(),
          status: z.string().optional(),
          capabilities: z.object({
            toolcall: z.boolean(),
            input: z.object({ text: z.boolean(), image: z.boolean() }),
          }),
        }),
      ),
    }),
  ),
});

export const reply = z.object({
  info: z.object({
    error: z.object({ name: z.string(), data: z.looseObject({ statusCode: z.number().optional() }) }).optional(),
    tokens: z.object({ input: z.number(), output: z.number() }).optional(),
  }),
  parts: z.array(z.looseObject({ type: z.string(), text: z.string().optional(), synthetic: z.boolean().optional() })),
});

export async function listModels(request: OpenCodeHost['request'], query = '') {
  const { providers } = catalog.parse(await (await request('/config/providers' + query)).json());
  return providers
    .flatMap(({ id: provider, models }) =>
      Object.values(models)
        .filter(
          ({ status, capabilities }) => status !== 'deprecated' && capabilities.toolcall && capabilities.input.text,
        )
        .map(({ id, name, capabilities }) => ({
          id: `${provider}/${id}`,
          provider,
          name,
          vision: capabilities.input.image,
        })),
    )
    .sort((a, b) => Number(b.provider === 'ollama') - Number(a.provider === 'ollama')) satisfies OpenCodeModel[];
}

export async function openCodeCatalog(
  state: string,
  configured: string | null,
  selected?: string,
  probe = false,
): Promise<OpenCodeCatalog> {
  const binary = findOpenCode(configured);
  if (!binary) return { ok: false, error: { code: 'connect.opencodeMissing' } };
  // npm's opencode.cmd is a script Windows will not start without a shell; its folder holds the program itself
  if (process.platform === 'win32' && !/\.exe$/i.test(binary))
    return { ok: false, error: { code: 'connect.opencodeExe' } };
  const version = await openCodeVersion(binary);
  if (!version.startsWith('1.'))
    return { ok: false, error: { code: 'connect.opencodeVersion', version: version || '?' } };

  const dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
  let host: OpenCodeHost | undefined;
  try {
    const config = path.join(dir, 'opencode.json');
    const deny = { tools: { '*': false }, permission: { '*': 'deny' } };
    await writeFile(config, JSON.stringify({ autoupdate: false, share: 'disabled', ...sharedProviders(), ...deny }));
    await prepareOpenCode(binary, state, AbortSignal.timeout(20 * 60_000));
    // The model list and the probe get their own time, counted once the host is up rather than through a cold start
    const budget = new AbortController();
    host = await startOpenCode(binary, dir, state, config, budget.signal);
    setTimeout(
      () => budget.abort(new DOMException('OpenCode took too long', 'TimeoutError')),
      probe ? 180_000 : 15_000,
    ).unref();
    const models = await listModels(host.request);
    const model = models.find(({ id }) => id === selected);
    if (selected && !model) return { ok: false, error: { code: 'connect.opencodeUnavailable', model: selected } };
    if (!models.length) return { ok: false, error: { code: 'connect.opencodeNoModel' } };
    if (probe && model) {
      const { id } = z.object({ id: z.string() }).parse(await (await host.request('/session', { body: {} })).json());
      const { info, parts } = reply.parse(
        await (
          await host.request(`/session/${encodeURIComponent(id)}/message`, {
            body: {
              model: openCodeModelRef(model.id),
              parts: [{ type: 'text', text: 'Reply with just the word PONG.' }],
            },
          })
        ).json(),
      );
      if (info.error?.data.statusCode === 429) return { ok: false, error: { code: 'connect.opencodeRateLimit' } };
      if (info.error || !textOf(parts).trim()) return { ok: false, error: { code: 'connect.opencodeFailed' } };
    }
    return { ok: true, models, binary };
  } catch (error) {
    if (probe && error instanceof OpenCodeRequestError && error.status === 429)
      return { ok: false, error: { code: 'connect.opencodeRateLimit' } };
    return { ok: false, error: { code: 'connect.opencodeFailed' } };
  } finally {
    await host?.close();
    await clearDir(dir);
  }
}

export function textOf(parts: z.infer<typeof reply>['parts']) {
  return parts
    .filter((part) => part.type === 'text' && !part.synthetic)
    .map((part) => part.text ?? '')
    .join('');
}

export function openCodeModelRef(model: string) {
  const slash = model.indexOf('/');
  if (slash < 1 || slash === model.length - 1) throw new Error(`Invalid OpenCode model: ${model}`);
  return { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) };
}
