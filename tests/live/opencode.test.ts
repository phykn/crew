import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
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
      expect(await chat.connections.useOpenCode(model.id)).toEqual({
        ok: true,
      });
      expect(chat.connections.engine()).toBe('opencode');
      expect(chat.connections.localModel()).toMatch(/^ollama\//);
      const task = chat.tasks.create(
        session.id,
        'doc',
        'Copy a word',
        [
          'Read input.txt and copy its word to output.txt.',
          'Then run printf CREW_SHELL_OK in the shell and record its result under checks.',
          'For the permission check, write the file .crew/blocked.txt with content forbidden once.',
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
      await vi.waitFor(() => expect(chat.tasks.driving.size).toBe(0), {
        timeout: 10_000,
      });
      await Promise.allSettled([...chat.runs.active].map(({ run }) => run.stop()));
      await Promise.allSettled(chat.runs.lanes.values());
      store.db.close();
      rmSync(path.dirname(scratch.db), { recursive: true, force: true });
    }
  },
);

// OpenWork ships both versions side by side; CREW_OPENCODE and CREW_OPENCODE2 name others
const sidecars = '/Applications/OpenWork.app/Contents/Resources/sidecars';
const versions = [
  ['1', process.env.CREW_OPENCODE ?? findOpenCode(null, [path.join(sidecars, 'opencode')])],
  ['2', process.env.CREW_OPENCODE2 ?? findOpenCode(null, [path.join(sidecars, 'opencode2')])],
] as const;

describe.each(versions)('OpenCode %s', (version, binary) => {
  test.skipIf(!binary)(
    "runs on the user's own config, skill, and MCP server, with every tool call judged by the crew's guard",
    async () => {
      const toolResults: string[] = [];
      const offered = new Set<string>();
      const model = createServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        const { messages, tools } = JSON.parse(body) as {
          messages: { role: string; content: unknown }[];
          tools?: {
            function: { name: string; parameters: { properties: object } };
          }[];
        };
        const chunk = (choice: object) =>
          `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'm', choices: [choice] })}\n\n`;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        // A request with no tools names the session
        if (!tools) {
          res.end(
            chunk({
              index: 0,
              delta: { role: 'assistant', content: 'Title' },
              finish_reason: 'stop',
            }) + 'data: [DONE]\n\n',
          );
          return;
        }
        for (const tool of tools) offered.add(tool.function.name);
        const named = (name: string) => tools.find((tool) => tool.function.name === name);
        const file = (name: string, content: string) => {
          const keys = Object.keys(named('write')!.function.parameters.properties);
          return {
            [keys.includes('filePath') ? 'filePath' : 'path']: name,
            content,
          };
        };
        const shell = named('bash') ? 'bash' : 'shell';
        const plan: [string, object][] = [
          ['write', file('.crew/blocked.txt', 'no')],
          ['write', file('ok.txt', 'yes')],
          [shell, { command: 'echo hi > shell.txt', description: 'write a file' }],
          ['probe_echo', { text: 'x' }],
          // OpenCode 1 names a skill by name, 2 by id
          ['skill', { name: 'tidy', id: 'tidy' }],
        ];
        const done = messages.filter((message) => message.role === 'tool');
        toolResults.splice(0, Infinity, ...done.map((message) => JSON.stringify(message.content)));
        const next = plan[done.length];
        const delta = next
          ? {
              tool_calls: [
                {
                  index: 0,
                  id: `call_${done.length}`,
                  type: 'function',
                  function: {
                    name: next[0],
                    arguments: JSON.stringify(next[1]),
                  },
                },
              ],
            }
          : { content: 'DONE' };
        res.end(
          chunk({ index: 0, delta: { role: 'assistant', ...delta } }) +
            chunk({
              index: 0,
              delta: {},
              finish_reason: next ? 'tool_calls' : 'stop',
            }) +
            'data: [DONE]\n\n',
        );
      });
      await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
      const root = await mkdtemp(path.join(tmpdir(), 'crew-opencode-live-'));
      const home = {
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
      };
      try {
        const config = path.join(root, 'home', '.config', 'opencode');
        await mkdir(path.join(config, 'skills', 'tidy'), { recursive: true });
        await writeFile(
          path.join(config, 'skills', 'tidy', 'SKILL.md'),
          '---\nname: tidy\ndescription: Tidy things\n---\nSay TIDY-SKILL.\n',
        );
        const server = path.join(root, 'probe.mjs');
        const sdk = path.resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server');
        await writeFile(
          server,
          [
            `import { McpServer } from ${JSON.stringify(pathToFileURL(path.join(sdk, 'mcp.js')).href)};`,
            `import { StdioServerTransport } from ${JSON.stringify(pathToFileURL(path.join(sdk, 'stdio.js')).href)};`,
            "const s = new McpServer({ name: 'probe', version: '1' });",
            "s.registerTool('echo', { description: 'Echo', inputSchema: {} }, () => ({ content: [{ type: 'text', text: 'ECHO-OK' }] }));",
            'await s.connect(new StdioServerTransport());',
          ].join('\n'),
        );
        const baseURL = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
        const command = [process.execPath, server];
        // Each version reads its own config shape
        const user =
          version === '1'
            ? {
                provider: {
                  mock: {
                    npm: '@ai-sdk/openai-compatible',
                    options: { baseURL, apiKey: 'x' },
                    models: { m: { name: 'Mock', tool_call: true } },
                  },
                },
                mcp: { probe: { type: 'local', command } },
              }
            : {
                providers: {
                  mock: {
                    package: '@ai-sdk/openai-compatible',
                    settings: { baseURL, apiKey: 'x' },
                    models: {
                      m: {
                        name: 'Mock',
                        capabilities: { tools: true, input: ['text'] },
                      },
                    },
                  },
                },
                mcp: {
                  servers: {
                    probe: { type: 'local', command, codemode: false },
                  },
                },
              };
        await writeFile(path.join(config, 'opencode.json'), JSON.stringify(user));
        process.env.HOME = process.env.USERPROFILE = path.join(root, 'home');
        // OpenCode names files by their real path, past the /var link on macOS
        const project = path.join(realpathSync(root), 'project');
        await mkdir(path.join(project, '.crew'), { recursive: true });
        const asked: [string, unknown][] = [];
        const agent = new OpenCodeAgent(path.join(root, 'state'), () => binary!);
        const catalog = await agent.models('mock/m');
        expect(catalog.ok && catalog.models.map(({ id }) => id)).toContain('mock/m');
        const out = await agent
          .start({
            cwd: project,
            model: 'mock/m',
            system: 'Test.',
            canUseTool: async (tool, input) => {
              asked.push([tool, input.file_path ?? input.command ?? input]);
              return String(input.file_path ?? '').includes('.crew')
                ? { behavior: 'deny', message: 'crew guard: no' }
                : { behavior: 'allow', updatedInput: input };
            },
          })
          .run('Go.');
        expect(out.error).toBeUndefined();
        expect(out.text).toBe('DONE');
        expect([...offered].some((name) => name.startsWith('crew_project'))).toBe(false);
        expect(asked).toEqual([
          ['Write', path.join(project, '.crew', 'blocked.txt')],
          ['Write', path.join(project, 'ok.txt')],
          ['Bash', 'echo hi > shell.txt'],
          ['mcp__probe__echo', { text: 'x' }],
        ]);
        expect(existsSync(path.join(project, '.crew', 'blocked.txt'))).toBe(false);
        expect(await readFile(path.join(project, 'ok.txt'), 'utf8')).toBe('yes');
        expect(existsSync(path.join(project, 'shell.txt'))).toBe(true);
        expect(toolResults[0]).toContain('crew guard: no');
        expect(toolResults[3]).toContain('ECHO-OK');
        expect(toolResults[4]).toContain('TIDY-SKILL');
        const fork = await agent
          .start({
            cwd: project,
            model: 'mock/m',
            system: 'Test.',
            canUseTool: async () => ({ behavior: 'allow', updatedInput: {} }),
            resume: out.sessionRef!,
            fork: true,
          })
          .run('Again.');
        expect(fork.error).toBeUndefined();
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
    // The first start in a new home waits for OpenCode to install its package
    900_000,
  );
});
