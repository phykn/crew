import { existsSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { loadSdk } from '../../src/backend/adapters/claude/agent';
import { OpenCodeAgent } from '../../src/backend/adapters/opencode/agent';
import { findOpenCode } from '../../src/backend/adapters/opencode/host';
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

test.skipIf(!findOpenCode(null))(
  'OpenCode offers a scripted model only the crew tools, and a call past them never runs',
  async () => {
    const offered: string[][] = [];
    const model = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { messages, tools } = JSON.parse(body);
      offered.push((tools ?? []).map((tool: { function: { name: string } }) => tool.function.name));
      const answered = messages.some((message: { role: string }) => message.role === 'tool');
      const delta = answered
        ? { content: 'DONE' }
        : {
            tool_calls: [
              ['crew_project_write', { file_path: 'out.txt', content: 'hi' }],
              ['bash', { command: 'touch pwned', description: 'x' }],
            ].map(([name, args], index) => ({
              index,
              id: `call_${index}`,
              type: 'function',
              function: { name, arguments: JSON.stringify(args) },
            })),
          };
      const chunk = (choice: object) =>
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [choice] })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        chunk({ index: 0, delta: { role: 'assistant', ...delta } }) +
          chunk({ index: 0, delta: {}, finish_reason: answered ? 'stop' : 'tool_calls' }) +
          'data: [DONE]\n\n',
      );
    });
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
    const root = await mkdtemp(path.join(tmpdir(), 'crew-opencode-live-'));
    const home = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    try {
      const openWork = path.join(root, 'home', '.config', 'openwork');
      await mkdir(openWork, { recursive: true });
      const baseURL = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
      await writeFile(
        path.join(openWork, 'runtime-opencode-config.json'),
        JSON.stringify({
          provider: {
            mock: {
              npm: '@ai-sdk/openai-compatible',
              name: 'Mock',
              options: { baseURL, apiKey: 'x' },
              models: { m: { name: 'Mock', tool_call: true } },
            },
          },
        }),
      );
      process.env.HOME = process.env.USERPROFILE = path.join(root, 'home');
      const project = path.join(root, 'project');
      await mkdir(project);
      const asked: string[] = [];
      const agent = new OpenCodeAgent(path.join(root, 'state'), () => null);
      const catalog = await agent.models('mock/m');
      expect(catalog.ok && catalog.models.map(({ id }) => id)).toContain('mock/m');
      const out = await agent
        .start({
          cwd: project,
          model: 'mock/m',
          system: 'Test.',
          canUseTool: async (tool, input) => {
            asked.push(tool);
            return { behavior: 'allow', updatedInput: input };
          },
        })
        .run('Go.');
      expect(out.error).toBeUndefined();
      expect(out.text).toBe('DONE');
      expect(new Set(offered.flat())).toEqual(
        new Set([
          'crew_project_read',
          'crew_project_list',
          'crew_project_write',
          'crew_project_edit',
          'crew_project_shell',
        ]),
      );
      expect(asked).toEqual(['Write']);
      expect(await readFile(path.join(project, 'out.txt'), 'utf8')).toBe('hi');
      expect(existsSync(path.join(project, 'pwned'))).toBe(false);
      const fork = await agent
        .start({
          cwd: project,
          model: 'mock/m',
          system: 'Test.',
          canUseTool: async () => ({ behavior: 'deny', message: '' }),
          resume: out.sessionRef!,
          fork: true,
        })
        .run('Again.');
      expect(fork.error).toBeUndefined();
      expect(fork.text).toBe('DONE');
      expect(fork.sessionRef).toMatch(/^ses/);
      expect(fork.sessionRef).not.toBe(out.sessionRef);
    } finally {
      for (const [key, value] of Object.entries(home)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      model.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  // The first start of a new state waits for OpenCode to install its package
  900_000,
);
