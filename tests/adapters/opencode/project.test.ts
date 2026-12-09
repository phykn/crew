import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, test, vi } from 'vitest';
import { projectTools } from '../../../src/backend/adapters/opencode/project';
import { Workflow } from '../../../src/backend/domain/workflow';
import { openChat } from '../../support';

test('OpenCode project tools wait for the crew lock and honor the approval card', async () => {
  const { chat, store, p, s, project, db } = openChat();
  const workflow = Workflow.parse({
    kind: 'doc',
    use: 'Write',
    steps: [{ id: 'write', role: 'writer', does: 'Write' }],
  });
  const first = store.createTask({ sessionId: s.id, kind: 'doc', title: 'First', request: '', workflow });
  const second = store.createTask({ sessionId: s.id, kind: 'doc', title: 'Second', request: '', workflow });
  const output = path.join(project, 'output.txt');
  const locks = chat.runs.locksOf(p);
  await locks.reserve(first.id, [chat.files.realPath(output)], () => {});
  const writer = store.readMember(p.id, 'writer');
  chat.members.setPermissions(writer.id, { tools: ['read', 'write'] });
  const server = projectTools(
    {
      cwd: project,
      model: 'local',
      system: '',
      canUseTool: chat.runs.guard(writer, p, s.id, second.id, 'opencode'),
    },
    new AbortController().signal,
  );
  const client = new Client({ name: 'test', version: '1' });
  const [upstream, downstream] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(downstream);
    await client.connect(upstream);
    const write = client.callTool({ name: 'write', arguments: { file_path: 'output.txt', content: 'orchid' } });
    await vi.waitFor(() => expect(locks.waiting.map((waiter) => waiter.taskId)).toContain(second.id));
    expect(existsSync(output)).toBe(false);
    locks.release(first.id);
    expect((await write).isError).toBe(false);
    expect(readFileSync(output, 'utf8')).toBe('orchid');
    expect(locks.wrote(second.id, 'output.txt')).toBe(true);

    const shell = () => client.callTool({ name: 'shell', arguments: { command: 'echo approved' } });
    const answer = async (value: string) => {
      const [id] = await vi.waitFor(() => {
        const ids = store.openQuestionIds(s.id, second.id);
        expect(ids).toHaveLength(1);
        return ids;
      });
      chat.questions.answer(id, value);
    };
    const refused = shell();
    await answer('refuse');
    expect((await refused).isError).toBe(true);
    const allowed = shell();
    await answer('allow');
    expect(await allowed).toMatchObject({
      isError: false,
      content: [{ type: 'text', text: expect.stringMatching(/^approved\s*$/) }],
    });
  } finally {
    locks.forget(first.id);
    locks.forget(second.id);
    await client.close();
    await server.close();
    store.db.close();
    rmSync(path.dirname(db), { recursive: true, force: true });
  }
});
