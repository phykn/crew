import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { AgentInput, ToolGate } from '../../app/ports';
import type { Server as OpenCodeServer } from './api';

// Where a run hands in its structured answer; the crew folder may not name a server this
export const RESULT_TOOLS = 'crew_result';
// The shell for a version without the gate plugin, whose own shell runs a command it reads as only changing folder unasked
export const SHELL_TOOLS = 'crew_shell';

// Only the app's in-process servers are served here, since OpenCode's own ask brings a command or URL server's calls to the guard
export async function serveMcp(
  input: AgentInput,
  signal: AbortSignal,
  submit: (value: unknown) => void,
  gate: (body: unknown) => Promise<object>,
  shell: boolean,
) {
  const gateToken = randomUUID();
  const routes = new Map<
    string,
    {
      token: string;
      connect: (transport: StreamableHTTPServerTransport) => Promise<void>;
      sessions: Map<string, StreamableHTTPServerTransport>;
    }
  >();
  const clients: Client[] = [];
  const server = createServer((req, res) => {
    if (req.url === '/gate' && req.method === 'POST' && req.headers.authorization === `Bearer ${gateToken}`) {
      void (async () => {
        let body = '';
        for await (const chunk of req) body += chunk;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await gate(JSON.parse(body))));
      })().catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      return;
    }
    const route = routes.get(req.url ?? '');
    if (!route || req.headers.authorization !== `Bearer ${route.token}`) {
      res.writeHead(404).end();
      return;
    }
    // OpenCode drops a tool call silent for five minutes, so answers stream and ping while the guard waits
    const ping = setInterval(() => {
      if (res.headersSent && !res.writableEnded) res.write(': ping\n\n');
    }, 20_000);
    res.once('close', () => clearInterval(ping));
    const handle = async () => {
      const sessionId = req.headers['mcp-session-id'];
      if (sessionId !== undefined) {
        const transport = typeof sessionId === 'string' ? route.sessions.get(sessionId) : undefined;
        if (!transport) {
          res.writeHead(404).end();
          return;
        }
        await transport.handleRequest(req, res);
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' }).end();
        return;
      }
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        onsessioninitialized: (id) => {
          route.sessions.set(id, transport);
        },
      });
      transport.onclose = () => {
        if (transport.sessionId) route.sessions.delete(transport.sessionId);
      };
      try {
        await route.connect(transport);
        await transport.handleRequest(req, res);
      } finally {
        if (!transport.sessionId) await transport.close();
      }
    };
    void handle().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const close = async () => {
    server.closeAllConnections();
    await Promise.allSettled([
      new Promise<void>((resolve) => server.close(() => resolve())),
      ...[...routes.values()].flatMap(({ sessions }) => [...sessions.values()].map((transport) => transport.close())),
      ...clients.map((client) => client.close()),
    ]);
  };
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const servers: Record<string, OpenCodeServer> = {};
    const guarded: string[] = [];
    const add = (
      name: string,
      create: () => {
        connect(transport: StreamableHTTPServerTransport): Promise<void>;
      },
    ) => {
      const token = randomUUID();
      const route = `/${encodeURIComponent(name)}`;
      routes.set(route, {
        token,
        connect: (transport) => create().connect(transport),
        sessions: new Map(),
      });
      servers[name] = {
        type: 'remote',
        url: origin + route,
        headers: { Authorization: `Bearer ${token}` },
      };
      guarded.push(name);
    };
    if (input.schema) add(RESULT_TOOLS, () => resultTools(input.schema!, signal, submit));
    if (shell) add(SHELL_TOOLS, () => shellTools(input, signal));
    for (const [name, value] of Object.entries(input.mcpServers ?? {})) {
      if (name === RESULT_TOOLS || name === SHELL_TOOLS) throw new Error(`Reserved MCP server name: ${name}`);
      const config = value as McpServerConfig;
      if (config.type === 'sdk') {
        const client = new Client({ name: 'crew', version: '1' });
        clients.push(client);
        const [local, remote] = InMemoryTransport.createLinkedPair();
        await config.instance.connect(remote);
        await client.connect(local, { signal });
        add(name, () => guardMcp(name, client, input.canUseTool, signal));
      } else if (config.type === 'http' || config.type === 'sse') {
        servers[name] = {
          type: 'remote',
          url: config.url,
          headers: config.headers,
        };
      } else {
        servers[name] = {
          type: 'local',
          command: [config.command, ...(config.args ?? [])],
          environment: config.env,
        };
      }
    }
    return { servers, guarded, gate: { url: `${origin}/gate`, token: gateToken }, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function guardMcp(name: string, client: Client, gate: ToolGate, signal: AbortSignal) {
  const proxy = new Server({ name, version: '1' }, { capabilities: { tools: {} } });
  proxy.setRequestHandler(ListToolsRequestSchema, (request) => client.listTools(request.params, { signal }));
  proxy.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    signal.throwIfAborted();
    const decision = await gate(`mcp__${name}__${params.name}`, params.arguments ?? {});
    signal.throwIfAborted();
    if (decision.behavior === 'deny') {
      return {
        isError: true,
        content: [{ type: 'text', text: decision.message }],
      };
    }
    // The app's own tools may wait hours on the user's card
    return client.callTool({ name: params.name, arguments: decision.updatedInput }, undefined, {
      signal,
      timeout: 24 * 60 * 60 * 1000,
    });
  });
  return proxy;
}

function resultTools(schema: Record<string, unknown>, signal: AbortSignal, submit: (value: unknown) => void) {
  const server = new McpServer({ name: RESULT_TOOLS, version: '1' });
  server.registerTool(
    'submit',
    {
      description: 'Submit the final structured result after completing all work for this turn.',
      inputSchema: z.fromJSONSchema(schema),
    },
    (value) => {
      signal.throwIfAborted();
      submit(value);
      return {
        content: [
          {
            type: 'text' as const,
            text: 'Result recorded. Finish with a brief confirmation.',
          },
        ],
      };
    },
  );
  return server;
}

function shellTools(input: AgentInput, signal: AbortSignal) {
  const server = new McpServer({ name: SHELL_TOOLS, version: '1' });
  server.registerTool(
    'run',
    {
      description:
        'Run a shell command in the project folder and return its output. Each command starts in the project folder, so name paths rather than changing folder.',
      inputSchema: {
        command: z.string(),
        timeout: z.number().optional().describe('Milliseconds to wait, at most 600000; 120000 if not given'),
      },
    },
    async ({ command, timeout }) => {
      signal.throwIfAborted();
      const decision = await input.canUseTool('Bash', { command });
      signal.throwIfAborted();
      if (decision.behavior === 'deny')
        return { isError: true, content: [{ type: 'text' as const, text: decision.message }] };
      const out = await runShell(
        String(decision.updatedInput.command ?? command),
        input.cwd,
        Math.min(timeout ?? 120_000, 600_000),
        signal,
      );
      return { isError: out.code !== 0, content: [{ type: 'text' as const, text: out.text }] };
    },
  );
  return server;
}

// The output's end is kept, where a failure says what went wrong
async function runShell(command: string, cwd: string, timeout: number, signal: AbortSignal) {
  const proc = spawn('/bin/sh', ['-c', command], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
  const keep = (chunk: Buffer) => {
    text = (text + chunk.toString()).slice(-30_000);
  };
  proc.stdout.on('data', keep);
  proc.stderr.on('data', keep);
  // The whole group goes, so a command's own children do not outlive it
  const kill = () => {
    try {
      process.kill(-proc.pid!, 'SIGKILL');
    } catch {
      // Already gone
    }
  };
  const timer = setTimeout(kill, timeout);
  signal.addEventListener('abort', kill, { once: true });
  const code = await new Promise<number>((resolve) => {
    proc.once('error', (error) => {
      keep(Buffer.from(String(error)));
      resolve(1);
    });
    proc.once('close', (status) => resolve(status ?? 1));
  });
  clearTimeout(timer);
  signal.removeEventListener('abort', kill);
  return { code, text: text || `(no output, exit code ${code})` };
}
