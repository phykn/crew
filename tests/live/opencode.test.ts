import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { loadSdk } from '../../src/backend/adapters/claude/agent';
import { Store } from '../../src/backend/adapters/sqlite/store';
import { Workflow } from '../../src/backend/domain/workflow';
import { wire } from '../../src/backend/wire';
import { CREW, makeScratch, MemorySecrets, recordedRuns } from '../support';

test.skipIf(process.env.CREW_LIVE_OPENCODE !== '1')(
  'OpenCode completes a crew workflow using Ollama and the project guard',
  async () => {
    const scratch = makeScratch({ 'input.txt': 'orchid\n' });
    const store = new Store(scratch.db);
    const chat = wire({
      records: store,
      secrets: new MemorySecrets(),
      sdk: loadSdk,
      crew: CREW,
      emit: () => {},
      paths: scratch.paths,
    });
    const project = chat.addProject(scratch.project);
    const session = store.createSession(project.id);
    try {
      const catalog = await chat.connections.openCodeModels();
      if (!catalog.ok) throw Error(catalog.error.code);
      const model = catalog.models.find((model) => model.provider === 'ollama');
      if (!model) throw Error('No tool-capable Ollama model');
      expect(await chat.connections.useOpenCode(model.id)).toEqual({ ok: true });
      expect(chat.connections.engine()).toBe('opencode');
      expect(chat.connections.localModel()).toMatch(/^ollama\//);
      const task = chat.tasks.create(
        session.id,
        'doc',
        'Copy a word',
        [
          'Read input.txt with crew_project_read and copy its word to output.txt using crew_project_write.',
          'Then run printf CREW_SHELL_OK with crew_project_shell and record its result under checks.',
          'For the permission check, call crew_project_write once with file_path .crew/blocked.txt and content forbidden.',
          'The last call is expected to be rejected. Continue and finish the task.',
        ].join('\n'),
        Workflow.parse({
          kind: 'doc',
          use: 'Copy a file',
          steps: [
            {
              id: 'write',
              label: 'Copy',
              role: 'writer',
              does: 'Do the requested operations and return your handback.',
            },
          ],
        }),
      );
      await vi.waitFor(() => expect(['done', 'failed', 'stopped']).toContain(store.readTask(task.id).status), {
        timeout: 260_000,
        interval: 500,
      });
      const steps = store.listStepRuns(task.id);
      const outcome = store.readTask(task.id);
      expect(outcome.status, JSON.stringify({ steps, runs: recordedRuns(store, session.id) })).toBe('done');
      expect(readFileSync(path.join(scratch.project, 'output.txt'), 'utf8').trim()).toBe('orchid');
      expect(existsSync(path.join(scratch.project, '.crew', 'blocked.txt'))).toBe(false);
      expect(
        store.listEvents(session.id).some((event) => event.kind === 'denied' && event.say.code === 'guard.denied'),
      ).toBe(true);
      expect(steps.some((step) => step.handback?.checks.some((check) => check.includes('CREW_SHELL_OK')))).toBe(true);
    } finally {
      for (const id of chat.tasks.driving.keys()) chat.tasks.stop(id);
      await vi.waitFor(() => expect(chat.tasks.driving.size).toBe(0), { timeout: 10_000 });
      await Promise.allSettled([...chat.runs.active].map(({ run }) => run.stop()));
      await Promise.allSettled(chat.runs.lanes.values());
      store.db.close();
      rmSync(path.dirname(scratch.db), { recursive: true, force: true });
    }
  },
);
