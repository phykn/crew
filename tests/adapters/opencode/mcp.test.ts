import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { serveMcp } from '../../../src/backend/adapters/opencode/mcp';

test("a crew server reaches OpenCode only through the run's guard, and only with its own token", async () => {
  const notes = new McpServer({ name: 'notes', version: '1' });
  notes.tool('save', { text: z.string() }, async ({ text }) => ({
    content: [{ type: 'text', text: `saved ${text}` }],
  }));
  const asked: string[] = [];
  const bridge = await serveMcp(
    {
      cwd: process.cwd(),
      model: 'local',
      system: '',
      mcpServers: {
        notes: { type: 'sdk', name: 'notes', instance: notes },
        // A command server goes to OpenCode as it is, whose ask brings each call to the guard
        local: { command: 'node', args: ['s.js'], env: { A: '1' } },
      },
      canUseTool: async (tool, input) => {
        asked.push(tool);
        return input.text === 'secret'
          ? { behavior: 'deny', message: 'not that' }
          : { behavior: 'allow', updatedInput: input };
      },
    },
    new AbortController().signal,
  );
  try {
    const notesServer = bridge.servers.notes;
    if (notesServer.type !== 'remote') throw new Error('expected a served route');
    const { url, headers } = notesServer;
    expect(bridge.guarded).toEqual(['notes']);
    expect((await fetch(url, { method: 'POST' })).status).toBe(404);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: headers as HeadersInit },
      }),
    );
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['save']);
    expect(await client.callTool({ name: 'save', arguments: { text: 'hi' } })).toMatchObject({
      content: [{ type: 'text', text: 'saved hi' }],
    });
    expect(await client.callTool({ name: 'save', arguments: { text: 'secret' } })).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'not that' }],
    });
    expect(asked).toEqual(['mcp__notes__save', 'mcp__notes__save']);
    expect(bridge.servers.local).toEqual({
      type: 'local',
      command: ['node', 's.js'],
      environment: { A: '1' },
    });
    await client.close();
  } finally {
    await bridge.close();
  }
});
