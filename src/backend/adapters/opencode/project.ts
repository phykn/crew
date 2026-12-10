import { execFile, spawn } from 'node:child_process';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import type { AgentInput } from '../../app/ports';
import { DiskFiles } from '../files/files';
import { networkEnv, windowsEnv } from './host';

export const PROJECT_TOOLS = 'crew_project';
const fileLimit = 128 * 1024;
const disk = new DiskFiles();
const WINDOWS = process.platform === 'win32';

// PowerShell on Windows, whose quoting the guard reads as it reads sh's; cmd's would hide writes from it
function runShell(command: string, cwd: string, signal: AbortSignal) {
  const [file, args] = WINDOWS
    ? [
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          // Korean Windows prints in its own code page otherwise, which reads back garbled
          `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; ${command}`,
        ],
      ]
    : ['/bin/sh', ['-c', command]];
  return new Promise<string>((resolve, reject) => {
    const proc = spawn(file, args, {
      cwd,
      env: { ...getDefaultEnvironment(), ...windowsEnv(), ...networkEnv(), PYTHONUTF8: '1' },
      // Its own process group, so a stop ends what the command started too
      detached: !WINDOWS,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let size = 0;
    const take = (chunk: Buffer) => {
      size += chunk.length;
      if (size <= fileLimit) out.push(chunk);
      else end(new Error(`Output passed ${fileLimit} bytes`));
    };
    proc.stdout.on('data', take);
    proc.stderr.on('data', take);
    const end = (error?: Error) => {
      if (proc.exitCode === null && proc.signalCode === null && proc.pid) {
        // Killing the shell alone leaves the programs it started running and holding its output open
        if (WINDOWS) execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => {});
        else {
          try {
            process.kill(-proc.pid, 'SIGKILL');
          } catch {
            // Already gone
          }
        }
      }
      if (error) reject(error);
    };
    const timer = setTimeout(() => end(new Error('Command timed out after 120 seconds')), 120_000);
    const abort = () => end(signal.reason instanceof Error ? signal.reason : new Error('Stopped'));
    signal.addEventListener('abort', abort, { once: true });
    proc.once('error', reject);
    proc.once('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      const text = Buffer.concat(out).toString('utf8').trimEnd();
      if (code === 0) resolve(text || 'Command completed.');
      else reject(new Error(`Command failed (exit ${code})${text ? `\n${text}` : ''}`));
    });
  });
}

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
      description: WINDOWS
        ? 'Run a PowerShell command from the project directory.'
        : 'Run a shell command (sh) from the project directory.',
      inputSchema: { command: z.string().min(1) },
    },
    (args) => call('Bash', args, ({ command }) => runShell(String(command), input.cwd, signal)),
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
