import { exec } from 'node:child_process';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import type { AgentInput } from '../../app/ports';
import { DiskFiles } from '../files/files';

export const PROJECT_TOOLS = 'crew_project';
const fileLimit = 128 * 1024;
const disk = new DiskFiles();

export function projectTools(input: AgentInput, signal: AbortSignal, submit?: (value: unknown) => void) {
  const server = new McpServer({ name: PROJECT_TOOLS, version: '1' });
  const file = { file_path: z.string().min(1) };
  const result = (text: string, isError = false) => ({ isError, content: [{ type: 'text' as const, text }] });
  const call = async (
    tool: string,
    args: Record<string, unknown>,
    work: (args: Record<string, unknown>) => Promise<string>,
  ) => {
    try {
      if (typeof args.file_path === 'string') args.file_path = disk.realPath(path.resolve(input.cwd, args.file_path));
      signal.throwIfAborted();
      const decision = await input.canUseTool(tool, args);
      signal.throwIfAborted();
      if (decision.behavior === 'deny') return result(decision.message, true);
      return result(await work(decision.updatedInput));
    } catch (error) {
      return result(error instanceof Error ? error.message : String(error), true);
    }
  };
  server.registerTool('read', { description: 'Read a project text file.', inputSchema: file }, (args) =>
    call('Read', args, async ({ file_path }) => {
      const handle = await open(String(file_path), 'r');
      try {
        if (!(await handle.stat()).isFile()) throw new Error('Expected a regular file');
        const buffer = Buffer.alloc(fileLimit);
        const { bytesRead } = await handle.read(buffer);
        const text = buffer.toString('utf8', 0, bytesRead);
        return bytesRead === fileLimit ? text + '\n[File truncated]' : text;
      } finally {
        await handle.close();
      }
    }),
  );
  server.registerTool('list', { description: 'List a project directory.', inputSchema: file }, (args) =>
    call('LS', args, async ({ file_path }) => (await readdir(String(file_path))).sort().slice(0, 1000).join('\n')),
  );
  server.registerTool(
    'write',
    {
      description: 'Create or replace a project text file.',
      inputSchema: { ...file, content: z.string() },
    },
    (args) =>
      call('Write', args, async ({ file_path, content }) => {
        const target = String(file_path);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, String(content), { signal });
        return `Wrote ${target}`;
      }),
  );
  server.registerTool(
    'edit',
    {
      description: 'Replace one unique occurrence of old_text in a project text file.',
      inputSchema: { ...file, old_text: z.string().min(1), new_text: z.string() },
    },
    (args) =>
      call('Edit', args, async ({ file_path, old_text, new_text }) => {
        const target = String(file_path);
        const text = await readFile(target, { encoding: 'utf8', signal });
        const old = String(old_text);
        const at = text.indexOf(old);
        if (at < 0 || text.indexOf(old, at + 1) >= 0) throw new Error('old_text must occur exactly once');
        await writeFile(target, text.slice(0, at) + String(new_text) + text.slice(at + old.length), { signal });
        return `Edited ${target}`;
      }),
  );
  server.registerTool(
    'shell',
    {
      description: 'Run a shell command from the project directory.',
      inputSchema: { command: z.string().min(1) },
    },
    (args) =>
      call('Bash', args, async ({ command }) => {
        const { stdout, stderr } = await promisify(exec)(String(command), {
          cwd: input.cwd,
          env: getDefaultEnvironment(),
          signal,
          timeout: 120_000,
          maxBuffer: fileLimit,
        });
        return [stdout, stderr].filter(Boolean).join('\n') || 'Command completed.';
      }),
  );
  if (input.schema && submit) {
    server.registerTool(
      'submit_result',
      {
        description: 'Submit the final structured result after completing all work for this turn.',
        inputSchema: z.fromJSONSchema(input.schema),
      },
      (value) => {
        signal.throwIfAborted();
        submit(value);
        return result('Result recorded. Finish with a brief confirmation.');
      },
    );
  }
  return server;
}
