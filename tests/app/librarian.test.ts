import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { openChat, reply } from '../support';

test('the librarian only marks where a new project stands, then folds in the commits made since, unless let go', async () => {
  const { store, fake, chat, p, project } = openChat({ 기록: [reply('정리함')] });
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, env }).toString().trim();
  const commit = (file: string) => {
    fs.writeFileSync(path.join(project, file), file);
    git('add', '.');
    git('commit', '-qm', file);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  const first = commit('a.txt');

  await chat.librarian.catchUp(p.id);
  expect(fake.calls).toEqual([]);
  const second = commit('b.txt');
  await chat.librarian.catchUp(p.id);
  // It waits on git, which is slow to start on Windows
  await vi.waitFor(() => expect(fake.calls.map((c) => c.role)).toEqual(['기록']), { timeout: 15_000 });
  expect(fake.calls[0].prompt).toContain(`git log --stat ${first}..${second}`);

  chat.members.fire(store.readMember(p.id, 'librarian').id);
  commit('c.txt');
  await chat.librarian.catchUp(p.id);
  expect(fake.calls).toHaveLength(1);
}, 30_000);
