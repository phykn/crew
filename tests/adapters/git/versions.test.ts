import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { GitVersions } from '../../../src/backend/adapters/git/versions';
import { handback, judges, never, openChat, reply, toolText, type Turn, words } from '../../support';
import { appServer } from '../../../src/backend/adapters/mcp/app';
import { say } from '../../../src/frontend/locale';

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'u',
      GIT_AUTHOR_EMAIL: 'u@x',
      GIT_COMMITTER_NAME: 'u',
      GIT_COMMITTER_EMAIL: 'u@x',
    },
  }).trim();

// 코드 작성 writes search.js through the guard; the user edits notes.md in the meantime
const crew = (project: () => string) => {
  const edit: Turn = async (prompt, options) => {
    const file = path.join(project(), 'search.js');
    await options.canUseTool!('Write', { file_path: file, content: '' }, {
      signal: new AbortController().signal,
    } as never);
    fs.writeFileSync(file, 'line 1\nline 2 fixed\n');
    fs.writeFileSync(path.join(project(), 'notes.md'), 'the user, meanwhile\n');
    return handback('c', { summary: '수정' })(prompt, options);
  };
  const pass = handback('x', { summary: '통과', verdict: 'pass', checks: ['ok'] });
  return { 통역: [reply('보고')], '코드 작성': [edit], '코드 검토': [pass], 시험: [pass] };
};

test(
  "in a git repository each version's diff shows the task's own files, and the user's branch, index, and folder are left alone",
  // Each git call starts a process, which takes a second on Windows
  { timeout: 60_000 },
  async () => {
    let folder = '';
    const { store, chat, s, project } = openChat(
      crew(() => folder),
      {
        files: { 'search.js': 'line 1\nline 2\n', 'notes.md': 'n\n', 'staged.txt': 'a\n' },
      },
    );
    folder = project;
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'start');
    // Uncommitted work and a staged file of the user's, from before the task
    fs.writeFileSync(path.join(project, 'search.js'), 'line 1\nline 2\n');
    fs.writeFileSync(path.join(project, 'staged.txt'), 'b\n');
    git(project, 'add', 'staged.txt');
    // HEAD, the branch, and what is staged, read from one call; the folder itself is meant to change
    const state = () =>
      git(project, 'status', '--porcelain=v2', '--branch', '--untracked-files=no')
        .split('\n')
        .filter((l) => /^# branch\.(oid|head)/.test(l) || /^1 [^.]/.test(l))
        .map((l) => (l.startsWith('1 ') ? `staged ${l.split(' ').at(-1)}` : l));
    const before = state();

    const task = chat.tasks.start(s.id, 'code', '검색', '검색 고쳐줘', undefined, true);
    await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'), { timeout: 30_000 });

    const versions = await chat.tasks.versions(task.id);
    expect(versions.map((v) => [v.label, v.files])).toEqual([['v1', ['search.js']]]);
    const change = (await chat.tasks.change(task.id, versions[0].id, 'search.js'))!;
    expect([change.label, change.diff.file, change.diff.status]).toEqual(['v1', 'search.js', 'changed']);
    expect(change.diff.lines.filter((l) => l.kind !== 'same' && l.kind !== 'hunk')).toEqual([
      { kind: 'del', text: 'line 2' },
      { kind: 'add', text: 'line 2 fixed' },
    ]);
    // The user's own edit is not the task's, so it has no diff to offer
    expect(await chat.tasks.change(task.id, versions[0].id, 'notes.md')).toBeNull();
    // The log line of the step that made it names the version, which is how the window offers the diff
    const made = store.listEvents(s.id).find((e) => words(e).startsWith('코드 작성: 코드 작성 완료'))!;
    expect(JSON.parse(made.detail!).version).toBe(versions[0].id);

    expect(state()).toEqual(before);

    // Deleting the session lets go of the commits kept for its tasks
    chat.deleteSession(s.id);
    await vi.waitFor(() => expect(git(project, 'for-each-ref', 'refs/crew/')).toBe(''), { timeout: 15_000 });
  },
);

test(
  "notes on lines of a version's diff reopen the task with each line as it reads, and join it while it works",
  { timeout: 60_000 },
  async () => {
    let folder = '';
    const edit: Turn = (prompt, options) => {
      fs.writeFileSync(path.join(folder, 'search.js'), 'line 1\nline 2 fixed\n');
      fs.writeFileSync(path.join(folder, 'new.js'), 'made\n');
      return handback('c', { summary: '수정' })(prompt, options);
    };
    const pass = handback('x', { summary: '통과', verdict: 'pass', checks: ['ok'] });
    const { store, chat, s, project } = openChat(
      { 통역: [reply('보고')], '코드 작성': [edit], '코드 검토': [pass], 시험: [pass], 감독: [judges('done'), never] },
      { files: { 'search.js': 'line 1\nline 2\n' } },
    );
    folder = project;
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'start');
    const task = chat.tasks.start(s.id, 'code', '검색', '검색 고쳐줘', undefined, true);
    await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'), { timeout: 30_000 });
    const [v] = await chat.tasks.versions(task.id);

    // The diff of search.js reads: hunk, line 1, -line 2, +line 2 fixed
    await expect(chat.tasks.notes(task.id, v.id, [{ file: 'search.js', from: 0, to: 1, text: 'x' }])).rejects.toThrow();
    await expect(chat.tasks.notes(task.id, v.id, [{ file: 'search.js', from: 2, to: 9, text: 'x' }])).rejects.toThrow();
    expect(store.readTask(task.id).status).toBe('done');

    const sent = await chat.tasks.notes(task.id, v.id, [
      { file: 'search.js', from: 2, to: 3, text: '대소문자 무시' },
      { file: 'new.js', from: 1, to: 1, text: '이 파일은 필요 없음' },
    ]);
    expect(sent).toBe(true);
    expect(store.readTask(task.id).status).not.toBe('done');
    const request = store.readTask(task.id).request;
    expect(request).toContain('search.js (v1)\n  - 2 | line 2\n  + 2 | line 2 fixed\n  Note: 대소문자 무시');
    expect(request).toContain('new.js (v1)\n  + 1 | made\n  Note: 이 파일은 필요 없음');

    expect(await chat.tasks.notes(task.id, v.id, [{ file: 'search.js', from: 1, to: 1, text: '첫 줄도' }])).toBe(true);
    expect(store.readTask(task.id).request).toContain('    1 | line 1\n  Note: 첫 줄도');
  },
);

test('outside a git repository the task runs as before and offers no diff', async () => {
  let folder = '';
  const { store, chat, s, project } = openChat(
    crew(() => folder),
    { files: { 'search.js': 'line 1\nline 2\n' } },
  );
  folder = project;
  const task = chat.tasks.start(s.id, 'code', '검색', '검색 고쳐줘', undefined, true);
  await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'), { timeout: 30_000 });
  expect(store.latestVersion(task.id)!.files).toEqual(['search.js']);
  expect(await chat.tasks.versions(task.id)).toEqual([]);
  // The names are still known, so the report can say what changed though it cannot show or undo it
  expect(await chat.tasks.results(s.id)).toEqual([
    { taskId: task.id, versionId: expect.any(Number), files: ['search.js'], kept: false, undone: false },
  ]);
  const made = store.listEvents(s.id).find((e) => words(e).startsWith('코드 작성: 코드 작성 완료'))!;
  expect(JSON.parse(made.detail!).version).toBeUndefined();
});

test(
  'says the commit a repository stands at, and none for a folder outside git or with no commit yet',
  { timeout: 60_000 },
  async () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'crew-head-'));
    try {
      const versions = new GitVersions();
      expect(await versions.head(dir)).toBeNull();
      git(dir, 'init', '-q');
      expect(await versions.head(dir)).toBeNull();
      fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
      git(dir, 'add', '.');
      git(dir, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'a');
      expect(await versions.head(dir)).toBe(git(dir, 'rev-parse', 'HEAD'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "puts a task's files back as they began, leaving one changed since and the user's index and HEAD alone",
  { timeout: 60_000 },
  async () => {
    const repo = fs.mkdtempSync(path.join(tmpdir(), 'crew-restore-'));
    // The project is a folder inside the repository, so paths are read from it, not from the repository's root
    const dir = path.join(repo, 'app');
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    };
    const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');
    try {
      write('changed.js', 'v0\n');
      write('later.js', 'v0\n');
      write('gone.js', 'v0\n');
      write('run.sh', 'echo\n');
      write('crlf.txt', 'v0\r\n');
      fs.chmodSync(path.join(dir, 'run.sh'), 0o755);
      git(repo, 'init', '-q');
      // As on Windows, where a checkout writes CRLF whatever the file had
      git(repo, 'config', 'core.autocrlf', 'true');
      git(repo, 'add', '.');
      git(repo, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'start');
      write('staged.txt', 'the user staged this\n');
      git(repo, 'add', 'app/staged.txt');
      const state = () => git(repo, 'diff', '--cached', '--name-status') + git(repo, 'rev-parse', 'HEAD');
      const before = state();

      const versions = new GitVersions();
      expect(await versions.mark(dir, 1, 'base')).toBe(true);
      write('changed.js', 'v1\n');
      write('later.js', 'v1\n');
      write('made/new.js', 'new\n');
      write('crlf.txt', 'v1\r\n');
      fs.rmSync(path.join(dir, 'gone.js'));
      fs.rmSync(path.join(dir, 'run.sh'));
      await versions.mark(dir, 1, 'version-1');
      write('later.js', 'the user, after\n');

      const files = ['changed.js', 'later.js', 'made/new.js', 'gone.js', 'run.sh', 'crlf.txt'];
      expect(await versions.restore(dir, 1, 'base', 'version-1', files)).toEqual({
        restored: ['changed.js', 'made/new.js', 'gone.js', 'run.sh', 'crlf.txt'],
        kept: ['later.js'],
      });
      // Each file keeps its own line endings, though the repository converts them
      expect([read('changed.js'), read('later.js'), read('crlf.txt')]).toEqual(['v0\n', 'the user, after\n', 'v0\r\n']);
      // The folder the task made goes with its file, and a script comes back runnable
      expect(fs.existsSync(path.join(dir, 'made'))).toBe(false);
      if (process.platform !== 'win32') expect(fs.statSync(path.join(dir, 'run.sh')).mode & 0o111).not.toBe(0);
      // A second undo finds the files already as they began, and still leaves the user's
      expect(await versions.restore(dir, 1, 'base', 'version-1', files)).toEqual({ restored: [], kept: ['later.js'] });
      expect(state()).toBe(before);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  },
);

test(
  'undoing a finished task puts its files back once the user allows it, and is refused while it or another task holds them',
  { timeout: 60_000 },
  async () => {
    let folder = '';
    const edit: Turn = async (prompt, options) => {
      for (const file of ['search.js', 'new.js'])
        await options.canUseTool!('Write', { file_path: path.join(folder, file), content: '' }, {
          signal: new AbortController().signal,
        } as never);
      fs.writeFileSync(path.join(folder, 'search.js'), 'fixed\n');
      fs.writeFileSync(path.join(folder, 'new.js'), 'made\n');
      return handback('c', { summary: '수정' })(prompt, options);
    };
    const pass = handback('x', { summary: '통과', verdict: 'pass', checks: ['ok'] });
    const { store, fake, chat, s, p, project } = openChat(
      { 통역: [reply('보고')], '코드 작성': [edit], '코드 검토': [pass], 시험: [pass] },
      { files: { 'search.js': 'v0\n' } },
    );
    folder = project;
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'start');
    const task = chat.tasks.start(s.id, 'code', '검색', '검색 고쳐줘', undefined, true);
    await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('done'), { timeout: 30_000 });
    const read = (file: string) => fs.readFileSync(path.join(project, file), 'utf8');
    const librarian = vi.spyOn(chat.librarian, 'run').mockImplementation(() => {});
    // Every report of the session is answered from one listing of the kept commits
    const listed = vi.spyOn(chat.versions, 'kept');
    const result = async () => (await chat.tasks.results(s.id)).map((r) => [r.files, r.kept, r.undone]);
    expect(await result()).toEqual([[['new.js', 'search.js'], true, false]]);
    expect(listed).toHaveBeenCalledTimes(1);

    // Another task holding one of its files refuses the undo rather than waiting
    const locks = chat.runs.locksOf(store.readProject(p.id));
    locks.take(99, [chat.files.realPath(path.join(project, 'search.js'))]);
    expect(await chat.tasks.revert(task.id)).toEqual({
      ok: false,
      why: { code: 'revert.busy', title: '검색', tasks: [99] },
    });
    await locks.release(99);

    // The interpreter's undo waits for the user's card, and nothing changes before it
    appServer(fake.sdk, chat, s.id);
    const card = () => store.listMessages(s.id).at(-1)?.question;
    const undone = toolText(fake, 'app_act', { action: 'tasks.revert', args: { task_id: task.id } });
    // The card follows a read of the task's refs, which takes a moment on Windows
    await vi.waitFor(() => expect(card()?.answer).toBeNull(), { timeout: 30_000 });
    expect(say(card()!.say!)).toContain('검색 업무가 바꾼 파일 new.js, search.js');
    expect(read('search.js')).toBe('fixed\n');
    chat.questions.answer(card()!.id, 'allow');
    expect(await undone).toContain('Put back new.js, search.js');
    expect(read('search.js')).toBe('v0\n');
    expect(fs.existsSync(path.join(project, 'new.js'))).toBe(false);
    // The undo shows wherever the report is read again, not only where it was pressed
    expect(await result()).toEqual([[['new.js', 'search.js'], true, true]]);
    const line = store.listEvents(s.id).find((e) => e.say?.code === 'task.reverted')!;
    expect(say(line.say!)).toBe('검색 업무 되돌림: new.js, search.js');
    expect(librarian.mock.calls.map(([, prompt]) => prompt)).toEqual([
      expect.stringContaining(`[Task #${task.id} undone]`),
    ]);

    // The undo is taken back: both files hold the task's work again, except one changed since, which is left
    fs.writeFileSync(path.join(project, 'search.js'), 'mine\n');
    expect(await chat.tasks.revert(task.id, true)).toEqual({ ok: true, restored: ['new.js'], kept: ['search.js'] });
    expect(fs.existsSync(path.join(project, 'new.js'))).toBe(true);
    expect(read('search.js')).toBe('mine\n');
    expect(await result()).toEqual([[['new.js', 'search.js'], true, false]]);
    expect(librarian.mock.lastCall![1]).toContain(`[Task #${task.id} back]`);

    store.writeTaskStatus(task.id, 'running', '', { code: 'task.reopen', title: '검색', text: 'x' });
    expect(await chat.tasks.revert(task.id)).toEqual({ ok: false, why: { code: 'revert.active', title: '검색' } });
  },
);

test(
  'a task stopped mid-write keeps what it wrote as a last version, so undo reaches it, and it is not reopened while undone',
  { timeout: 60_000 },
  async () => {
    let folder = '';
    let wrote = false;
    const cut: Turn = async (prompt, options) => {
      await options.canUseTool!('Write', { file_path: path.join(folder, 'search.js'), content: '' }, {
        signal: new AbortController().signal,
      } as never);
      fs.writeFileSync(path.join(folder, 'search.js'), 'half\n');
      wrote = true;
      return never(prompt, options);
    };
    const { store, chat, s, project } = openChat(
      { 통역: [reply('보고')], '코드 작성': [cut] },
      { files: { 'search.js': 'v0\n' } },
    );
    folder = project;
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'start');
    const task = chat.tasks.start(s.id, 'code', '검색', '검색 고쳐줘', undefined, true);
    await vi.waitFor(() => expect(wrote).toBe(true), { timeout: 30_000 });
    expect(await chat.tasks.versions(task.id)).toEqual([]);
    chat.tasks.stop(task.id);
    await vi.waitFor(() => expect(store.readTask(task.id).status).toBe('stopped'), { timeout: 30_000 });
    // Read the moment it stops, as the window does, the versions already hold what the cut run wrote
    expect((await chat.tasks.versions(task.id)).map((v) => v.files)).toEqual([['search.js']]);

    const undoing = chat.tasks.revert(task.id);
    expect(chat.tasks.reopen(task.id, '계속')).toBe(false);
    expect(chat.tasks.resume(task.id)).toBe(false);
    expect(await undoing).toEqual({ ok: true, restored: ['search.js'], kept: [] });
    expect(fs.readFileSync(path.join(project, 'search.js'), 'utf8')).toBe('v0\n');
    // Once undone, more words go on from where it stopped
    expect(chat.tasks.reopen(task.id, '계속')).toBe(true);
    expect(store.readTask(task.id).status).not.toBe('stopped');
  },
);

test('a changed line that itself starts with dashes or pluses stays in the diff', { timeout: 60_000 }, async () => {
  const { project } = openChat({}, { files: { 'q.sql': '-- drop old\nselect 1;\n' } });
  git(project, 'init', '-q');
  const versions = new GitVersions();
  await versions.mark(project, 1, 'base');
  fs.writeFileSync(path.join(project, 'q.sql'), '++ x\nselect 1;\n');
  await versions.mark(project, 1, 'version-1');
  const [diff] = await versions.diff(project, 1, 'base', 'version-1', ['q.sql']);
  expect(diff.lines.filter((l) => l.kind === 'del' || l.kind === 'add')).toEqual([
    { kind: 'del', text: '-- drop old' },
    { kind: 'add', text: '++ x' },
  ]);
});

test('a version’s files are counted in one git process, by their own names, and a very long line is cut', async () => {
  const project = fs.mkdtempSync(path.join(tmpdir(), 'crew-count-'));
  const folder = path.join(project, 'app');
  fs.mkdirSync(path.join(folder, '[id]'), { recursive: true });
  const write = (file: string, text: string | Buffer) => fs.writeFileSync(path.join(folder, file), text);
  write('[id]/페이지.js', 'a\nb\nc\n');
  write('gone.js', '1\n2\n');
  write('logo.png', Buffer.from([0, 1, 2]));
  git(project, 'init', '-q');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'start');
  const versions = new GitVersions();
  await versions.mark(folder, 1, 'base');
  write('[id]/페이지.js', 'a\nB\nc\nd\n');
  fs.rmSync(path.join(folder, 'gone.js'));
  write('logo.png', Buffer.from([0, 1, 3]));
  write('min.js', 'x'.repeat(5000));
  write('d', 'someone else\n');
  await versions.mark(folder, 1, 'version-1');

  const files = ['[id]/페이지.js', 'gone.js', 'logo.png', 'min.js'];
  const counted = await versions.count(folder, 1, 'base', 'version-1', files);
  expect(counted).toEqual([
    { file: '[id]/페이지.js', status: 'changed', binary: false, added: 2, removed: 1 },
    { file: 'gone.js', status: 'deleted', binary: false, added: 0, removed: 2 },
    { file: 'logo.png', status: 'changed', binary: true, added: 0, removed: 0 },
    { file: 'min.js', status: 'added', binary: false, added: 1, removed: 0 },
  ]);
  // More names than a command line takes are counted all the same
  const many = [...files, ...Array.from({ length: 2000 }, (_, n) => `long/name/that/is/not/there/${n}.js`)];
  expect(await versions.count(folder, 1, 'base', 'version-1', many)).toEqual(counted);

  const [long] = await versions.diff(folder, 1, 'base', 'version-1', ['min.js']);
  expect(long.cut).toBe(true);
  expect(long.lines.at(-1)!.text).toHaveLength(2001);
  fs.rmSync(project, { recursive: true, force: true });
});

test('an edit of the same size made right after a git add is in the version', { timeout: 60_000 }, async () => {
  const { project } = openChat({}, { files: { 'a.txt': 'v0\n' } });
  git(project, 'init', '-q');
  const file = path.join(project, 'a.txt');
  // The add and the edit share a second, and the version is taken in a later one
  const then = new Date(Math.floor(Date.now() / 1000) * 1000 - 5000);
  fs.utimesSync(file, then, then);
  git(project, 'add', 'a.txt');
  fs.writeFileSync(file, 'v1\n');
  fs.utimesSync(file, then, then);
  fs.utimesSync(path.join(project, '.git', 'index'), then, then);
  await new GitVersions().mark(project, 1, 'base');
  expect(git(project, 'show', 'refs/crew/task-1/base:a.txt')).toBe('v1');
});

test(
  'the kept versions are listed once, stay true as versions come and go, and are listed again after refs removed by hand',
  { timeout: 60_000 },
  async () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'crew-refs-'));
    git(dir, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(dir, 'a.js'), 'a\n');
    const other = new GitVersions();
    await other.mark(dir, 1, 'base');
    const versions = new GitVersions();
    const kept = async () => [...(await versions.kept(dir, [1, 2]))];
    // A version kept while the first listing is under way is in it
    const [first] = await Promise.all([kept(), versions.mark(dir, 1, 'version-1')]);
    expect(first[0][1]).toContain('base');
    await versions.mark(dir, 2, 'base');
    await versions.mark(dir, 2, 'base');
    expect(await kept()).toEqual([
      [1, ['base', 'version-1']],
      [2, ['base']],
    ]);
    const path0 = process.env.PATH;
    try {
      // With no git to start, only what is remembered can answer
      process.env.PATH = '';
      expect((await kept())[0][1]).toEqual(['base', 'version-1']);
    } finally {
      process.env.PATH = path0;
    }
    await versions.forget(dir, [2]);
    expect((await kept())[1]).toEqual([2, []]);
    expect(git(dir, 'for-each-ref', '--format=%(refname)')).not.toContain('task-2');

    git(dir, 'update-ref', '-d', 'refs/crew/task-1/version-1');
    await expect(versions.diff(dir, 1, 'base', 'version-1', ['a.js'])).rejects.toThrow();
    expect((await kept())[0]).toEqual([1, ['base']]);
  },
);
