import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { OpenCodeCatalog } from '../../domain/providers';
import { openCodeShape, type OpenCodeShape } from './api';
import { clearDir, findOpenCode, OpenCodeRequestError, prepareOpenCode, startOpenCode } from './host';

export async function openCodeCatalog(
  state: string,
  configured: string | null,
  selected?: string,
  probe = false,
): Promise<OpenCodeCatalog> {
  const found = await findOpenCode(configured);
  if (!found) return { ok: false, error: { code: 'connect.opencodeMissing' } };
  // npm's opencode.cmd is a script Windows will not start without a shell; its folder holds the program itself
  if (process.platform === 'win32' && !/\.exe$/i.test(found.binary))
    return { ok: false, error: { code: 'connect.opencodeExe' } };
  const shape = openCodeShape(found.version);
  if (!shape) return { ok: false, error: { code: 'connect.opencodeVersion', version: found.version || '?' } };
  // The model list and the probe get their own time, counted once the host is up rather than through a cold start
  const budget = new AbortController();
  let host: Awaited<ReturnType<typeof startBare>> | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    host = await startBare(state, found.binary, shape, undefined, AbortSignal.timeout(20 * 60_000), budget.signal);
    timer = setTimeout(
      () => budget.abort(new DOMException('OpenCode took too long', 'TimeoutError')),
      probe ? 180_000 : 15_000,
    );
    const { api } = host;
    const models = await api.models();
    const model = models.find(({ id }) => id === selected);
    if (selected && !model) return { ok: false, error: { code: 'connect.opencodeUnavailable', model: selected } };
    if (!models.length) return { ok: false, error: { code: 'connect.opencodeNoModel' } };
    if (probe && model) {
      const answer = await api.probe(model.id);
      if (answer === 'rate') return { ok: false, error: { code: 'connect.opencodeRateLimit' } };
      if (answer === 'failed') return { ok: false, error: { code: 'connect.opencodeFailed' } };
    }
    return { ok: true, models, binary: found.binary, plugins: [...new Set(await api.plugins())] };
  } catch (error) {
    if (probe && error instanceof OpenCodeRequestError && error.status === 429)
      return { ok: false, error: { code: 'connect.opencodeRateLimit' } };
    return { ok: false, error: { code: 'connect.opencodeFailed' } };
  } finally {
    clearTimeout(timer);
    await host?.close();
  }
}

// A deleted crew session's runs are taken out of the user's own OpenCode history; one already gone is no failure
export async function removeSessions(state: string, configured: string | null, cwd: string, sessions: string[]) {
  const found = await findOpenCode(configured);
  const shape = found && openCodeShape(found.version);
  if (!shape) return;
  const signal = AbortSignal.timeout(60_000);
  const host = await startBare(state, found.binary, shape, cwd, signal, signal).catch(() => undefined);
  // A failure leaves them in the history, which is all it costs
  for (const session of sessions) await host?.api.remove(session).catch(() => undefined);
  await host?.close();
}

// A server that offers the model no tool, for what crew asks of OpenCode outside a run; with no folder named it runs in
// an empty one of its own
async function startBare(
  state: string,
  binary: string,
  shape: OpenCodeShape,
  cwd: string | undefined,
  prepare: AbortSignal,
  signal: AbortSignal,
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
  try {
    const config = path.join(dir, 'opencode.json');
    await writeFile(config, JSON.stringify(shape.config('Answer briefly.', {})));
    await prepareOpenCode(binary, shape.health, state, prepare);
    const host = await startOpenCode(binary, cwd ?? dir, config, signal);
    return {
      api: shape.connect(host.request, cwd ?? dir),
      close: async () => {
        await host.close();
        await clearDir(dir);
      },
    };
  } catch (error) {
    await clearDir(dir);
    throw error;
  }
}
