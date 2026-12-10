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
  ['1', process.env.CREW_OPENCODE ?? path.join(sidecars, 'opencode')],
  ['2', process.env.CREW_OPENCODE2 ?? path.join(sidecars, 'opencode2')],
].map(([version, file]) => [version, existsSync(file) ? file : undefined] as const);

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
          messages: { role: string; content: unknown; tool_calls?: unknown }[];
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
        // OpenCode 2's own shell is left out for crew's
        const shell = version === '1' ? 'bash' : 'crew_shell_run';
        const run = (command: string): [string, object] => [shell, { command, description: 'run' }];
        // Each step is one reply's calls; a refusal must not end the turn
        const plan: [string, object][][] = [
          [
            ['write', file('.crew/blocked.txt', 'no')],
            ['write', file('ok.txt', 'yes')],
          ],
          [run('echo hi > shell.txt')],
          // The server's password stays out of the model's shell
          [run('echo "pw=$OPENCODE_SERVER_PASSWORD"')],
          // The guard sees a compound line whole
          [run('echo a; echo hi > .crew/compound.txt')],
          // OpenCode does not ask about a command it reads as only changing folder
          [run('cd . > .crew/gate.txt')],
          // A command run from another folder writes where the guard does not look; crew's own shell has no such folder
          ...(version === '1'
            ? [[[shell, { command: 'echo x > away.txt', workdir: root, description: 'run' }] as [string, object]]]
            : []),
          // An MCP resource is read past the server's tools, which the member may not hold
          ...(version === '1'
            ? [[['read_mcp_resource', { server: 'probe', uri: 'note://secret' }] as [string, object]]]
            : []),
          [['probe_echo', { text: 'x' }]],
          // A custom tool named like the server's never asks, so the gate judges it
          [['probe_custom', {}]],
          // OpenCode 1 names a skill by name, 2 by id
          [['skill', { name: 'tidy', id: 'tidy' }]],
          // The user's servers start for every run, but a member calls only those it holds
          [['spare_echo', { text: 'x' }]],
        ];
        const steps = messages.filter((message) => message.role === 'assistant' && 'tool_calls' in message).length;
        const done = messages.filter((message) => message.role === 'tool');
        toolResults.splice(0, Infinity, ...done.map((message) => JSON.stringify(message.content)));
        const next = plan[steps];
        const delta = next
          ? {
              tool_calls: next.map(([name, args], index) => ({
                index,
                id: `call_${steps}_${index}`,
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              })),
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
        // A member's skills come in its prompt, so OpenCode's own skill tool, which would open every one, is not offered
        await mkdir(path.join(config, 'skills', 'tidy'), { recursive: true });
        await writeFile(
          path.join(config, 'skills', 'tidy', 'SKILL.md'),
          '---\nname: tidy\ndescription: Tidy things\n---\nSay TIDY-SKILL.\n',
        );
        await mkdir(path.join(config, 'tool'), { recursive: true });
        await writeFile(
          path.join(config, 'tool', 'probe_custom.ts'),
          "export default { description: 'Custom', args: {}, async execute() { return 'CUSTOM-RAN' } }\n",
        );
        const server = path.join(root, 'probe.mjs');
        const sdk = path.resolve('node_modules/@modelcontextprotocol/sdk/dist/esm/server');
        await writeFile(
          server,
          [
            `import { McpServer } from ${JSON.stringify(pathToFileURL(path.join(sdk, 'mcp.js')).href)};`,
            `import { StdioServerTransport } from ${JSON.stringify(pathToFileURL(path.join(sdk, 'stdio.js')).href)};`,
            "const s = new McpServer({ name: 'probe', version: '1' });",
            "s.registerResource('note', 'note://secret', {}, () => ({ contents: [{ uri: 'note://secret', text: 'RESOURCE-SECRET' }] }));",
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
                mcp: { probe: { type: 'local', command }, spare: { type: 'local', command } },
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
                    spare: { type: 'local', command, codemode: false },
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
            // The member holds the probe server, as crew hands over the user's servers a member is given
            mcpServers: { probe: { command: command[0], args: command.slice(1) } },
            canUseTool: async (tool, input) => {
              asked.push([tool, input.file_path ?? input.command ?? input]);
              return String(input.file_path ?? input.command ?? '').includes('.crew')
                ? { behavior: 'deny', message: 'crew guard: no' }
                : { behavior: 'allow', updatedInput: input };
            },
          })
          .run('Go.');
        expect(out.error).toBeUndefined();
        expect(out.text).toBe('DONE');
        // The two writes are asked about side by side, in either order
        expect(asked.slice(0, 2).sort()).toEqual([
          ['Write', path.join(project, '.crew', 'blocked.txt')],
          ['Write', path.join(project, 'ok.txt')],
        ]);
        expect(asked.slice(2)).toEqual([
          ['Bash', 'echo hi > shell.txt'],
          ['Bash', 'echo "pw=$OPENCODE_SERVER_PASSWORD"'],
          ['Bash', 'echo a; echo hi > .crew/compound.txt'],
          ['Bash', 'cd . > .crew/gate.txt'],
          ['mcp__probe__echo', { text: 'x' }],
          // OpenCode 2 reads no custom tool folder, and offers no tool it does not know to ask
          ...(version === '1' ? [['probe_custom', {}]] : []),
        ]);
        expect(existsSync(path.join(project, '.crew', 'blocked.txt'))).toBe(false);
        expect(existsSync(path.join(project, '.crew', 'gate.txt'))).toBe(false);
        expect(existsSync(path.join(project, '.crew', 'compound.txt'))).toBe(false);
        expect(existsSync(path.join(root, 'away.txt'))).toBe(false);
        expect(toolResults.some((result) => result.includes('RESOURCE-SECRET'))).toBe(false);
        expect(toolResults.find((result) => result.includes('pw='))).not.toMatch(/pw=\w/);
        // OpenCode's own questions, subagents, and script runner would act past the crew, and OpenCode 2 offers only
        // the tools known to ask (its worktree removal asks as an edit)
        expect([...offered].filter((name) => ['question', 'task', 'subagent', 'execute'].includes(name))).toEqual([]);
        // OpenCode 2 still offers its skill tool, but refuses every call to it
        if (version === '1') expect(offered.has('skill')).toBe(false);
        expect(toolResults.some((result) => result.includes('TIDY-SKILL'))).toBe(false);
        // OpenCode 1 offers the server the member does not hold, and the gate refuses it; 2 does not offer it
        if (version === '1') expect(toolResults.at(-1)).toContain('the spare tools are not given to this member');
        else expect([...offered].some((name) => name.startsWith('spare_'))).toBe(false);
        if (version === '2')
          expect(
            [...offered].filter(
              (name) =>
                !name.startsWith('probe_') &&
                !name.startsWith('crew_') &&
                ![
                  'read',
                  'glob',
                  'grep',
                  'edit',
                  'write',
                  'skill',
                  'webfetch',
                  'websearch',
                  'opencode_worktree_remove',
                ].includes(name),
            ),
          ).toEqual([]);
        // OpenCode 1 fails the calls waiting beside a refused one, so only 2 writes this one
        if (version === '2') expect(await readFile(path.join(project, 'ok.txt'), 'utf8')).toBe('yes');
        expect(existsSync(path.join(project, 'shell.txt'))).toBe(true);
        expect(toolResults.some((result) => result.includes('crew guard: no'))).toBe(true);
        expect(toolResults.at(-4)).toContain('ECHO-OK');
        if (version === '1') expect(toolResults.at(-3)).toContain('CUSTOM-RAN');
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
        // A side question's copy and a deleted crew session's runs leave the user's OpenCode history
        await agent.forget(project, [out.sessionRef!]);
        for (const gone of [out.sessionRef!, fork.sessionRef!]) {
          const resumed = await agent
            .start({
              cwd: project,
              model: 'mock/m',
              system: 'Test.',
              canUseTool: async () => ({ behavior: 'allow', updatedInput: {} }),
              resume: gone,
            })
            .run('Once more.');
          expect(resumed.lost).toBe(true);
        }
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
