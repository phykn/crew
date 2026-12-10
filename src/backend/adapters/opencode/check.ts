import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { OpenCodeCatalog } from '../../domain/providers';
import { openCodeApi } from './api';
import {
  clearDir,
  findOpenCode,
  type OpenCodeHost,
  OpenCodeRequestError,
  prepareOpenCode,
  startOpenCode,
} from './host';

export async function openCodeCatalog(
  state: string,
  configured: string | null,
  selected?: string,
  probe = false,
): Promise<OpenCodeCatalog> {
  const found = await findOpenCode(configured);
  if (!found) return { ok: false, error: { code: 'connect.opencodeMissing' } };
  const { binary, version } = found;
  // npm's opencode.cmd is a script Windows will not start without a shell; its folder holds the program itself
  if (process.platform === 'win32' && !/\.exe$/i.test(binary))
    return { ok: false, error: { code: 'connect.opencodeExe' } };
  // The folder the catalog is read in only names where OpenCode looks; nothing is written there
  const shape = openCodeApi(version, async () => new Response(), tmpdir());
  if (!shape)
    return {
      ok: false,
      error: { code: 'connect.opencodeVersion', version: version || '?' },
    };

  const dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
  let host: OpenCodeHost | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const config = path.join(dir, 'opencode.json');
    await writeFile(config, JSON.stringify(shape.config('Answer briefly.', {})));
    await prepareOpenCode(binary, shape.health, state, AbortSignal.timeout(20 * 60_000));
    // The model list and the probe get their own time, counted once the host is up rather than through a cold start
    const budget = new AbortController();
    host = await startOpenCode(binary, dir, config, budget.signal);
    timer = setTimeout(
      () => budget.abort(new DOMException('OpenCode took too long', 'TimeoutError')),
      probe ? 180_000 : 15_000,
    );
    const api = openCodeApi(version, host.request, dir)!;
    const models = await api.models();
    const model = models.find(({ id }) => id === selected);
    if (selected && !model)
      return {
        ok: false,
        error: { code: 'connect.opencodeUnavailable', model: selected },
      };
    if (!models.length) return { ok: false, error: { code: 'connect.opencodeNoModel' } };
    if (probe && model) {
      const answer = await api.probe(model.id);
      if (answer === 'rate') return { ok: false, error: { code: 'connect.opencodeRateLimit' } };
      if (answer === 'failed') return { ok: false, error: { code: 'connect.opencodeFailed' } };
    }
    return { ok: true, models, binary, plugins: [...new Set(await api.plugins())] };
  } catch (error) {
    if (probe && error instanceof OpenCodeRequestError && error.status === 429)
      return { ok: false, error: { code: 'connect.opencodeRateLimit' } };
    return { ok: false, error: { code: 'connect.opencodeFailed' } };
  } finally {
    clearTimeout(timer);
    await host?.close();
    await clearDir(dir);
  }
}

// A deleted crew session's runs are taken out of the user's own OpenCode history; one already gone is no failure
export async function removeSessions(state: string, configured: string | null, cwd: string, sessions: string[]) {
  const found = await findOpenCode(configured);
  if (!found) return;
  const { binary, version } = found;
  const shape = openCodeApi(version, async () => new Response(), cwd);
  if (!shape) return;
  const dir = await mkdtemp(path.join(tmpdir(), 'crew-opencode-'));
  let host: OpenCodeHost | undefined;
  try {
    const config = path.join(dir, 'opencode.json');
    await writeFile(config, JSON.stringify(shape.config('Answer briefly.', {})));
    const signal = AbortSignal.timeout(60_000);
    await prepareOpenCode(binary, shape.health, state, signal);
    host = await startOpenCode(binary, cwd, config, signal);
    const api = openCodeApi(version, host.request, cwd)!;
    for (const session of sessions) await api.remove(session).catch(() => undefined);
  } catch {
    // Left in the history, which is all a failure here costs
  } finally {
    await host?.close();
    await clearDir(dir);
  }
}
