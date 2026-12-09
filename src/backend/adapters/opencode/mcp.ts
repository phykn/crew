import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { AgentInput, ToolGate } from '../../app/ports';
import { projectTools, PROJECT_TOOLS } from './project';

export async function serveMcp(input: AgentInput, signal: AbortSignal, submit?: (value: unknown) => void) {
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
    const servers: Record<
      string,
      { type: 'remote'; url: string; enabled: true; oauth: false; timeout: number; headers: object }
    > = {};
    const add = (name: string, create: () => { connect(transport: StreamableHTTPServerTransport): Promise<void> }) => {
      const token = randomUUID();
      const route = `/${encodeURIComponent(name)}`;
      routes.set(route, { token, connect: (transport) => create().connect(transport), sessions: new Map() });
      servers[name] = {
        type: 'remote',
        url: origin + route,
        enabled: true,
        oauth: false,
        // OpenCode gives a tool a minute by default, and a call may wait hours on the user's card
        timeout: 24 * 60 * 60 * 1000,
        headers: { Authorization: `Bearer ${token}` },
      };
    };
    add(PROJECT_TOOLS, () => projectTools(input, signal, submit));
    for (const [name, value] of Object.entries(input.mcpServers ?? {})) {
      if (name === PROJECT_TOOLS) throw new Error(`Reserved MCP server name: ${name}`);
      signal.throwIfAborted();
      const client = new Client({ name: 'crew', version: '1' });
      clients.push(client);
      // A server started through npx may first download itself
      const connect = { timeout: 30_000, signal };
      const config = value as McpServerConfig;
      if (config.type === 'sdk') {
        const [local, remote] = InMemoryTransport.createLinkedPair();
        await config.instance.connect(remote);
        await client.connect(local, connect);
      } else {
        try {
          if (config.type === 'http' || config.type === 'sse') {
            const url = new URL(config.url);
            const options = { requestInit: { headers: config.headers } };
            const transport =
              config.type === 'http'
                ? new StreamableHTTPClientTransport(url, options)
                : new SSEClientTransport(url, options);
            await client.connect(transport, connect);
          } else {
            await client.connect(new StdioClientTransport({ ...config, cwd: input.cwd }), connect);
          }
        } catch {
          signal.throwIfAborted();
          // As on Claude, a server that will not start leaves the run without its tools rather than failing it
          continue;
        }
      }
      add(name, () => guardMcp(name, client, input.canUseTool, signal, config.timeout));
    }
    return { servers, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function guardMcp(name: string, client: Client, gate: ToolGate, signal: AbortSignal, timeout?: number) {
  const proxy = new Server({ name, version: '1' }, { capabilities: { tools: {} } });
  proxy.setRequestHandler(ListToolsRequestSchema, (request) => client.listTools(request.params, { signal }));
  proxy.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    signal.throwIfAborted();
    const decision = await gate(`mcp__${name}__${params.name}`, params.arguments ?? {});
    signal.throwIfAborted();
    if (decision.behavior === 'deny') {
      return { isError: true, content: [{ type: 'text', text: decision.message }] };
    }
    return client.callTool({ name: params.name, arguments: decision.updatedInput }, undefined, { signal, timeout });
  });
  return proxy;
}
