import path from 'node:path';
import { expect, test } from 'vitest';
import { checkCall, type Policy, projectWrites, writeTargets } from '../../src/backend/domain/policy';

test('write targets are read from redirects, tee, cp, sed -i, and PowerShell, not from quoted text', () => {
  expect(writeTargets('echo "a > b" > out.txt 2>&1')).toEqual(['out.txt']);
  expect(writeTargets('cat x | tee log.txt; cp a.txt dist/a.txt')).toEqual(['log.txt', 'dist/a.txt']);
  expect(writeTargets("sed -i 's/a/b/' file.js")).toEqual(['file.js']);
  expect(writeTargets('Set-Content -Path notes.md -Value hi')).toEqual(['notes.md']);
  expect(writeTargets('x=$(python cli.py 2>/dev/null)')).toEqual(['/dev/null']);
});

test('a shell call made only of looking reserves nothing; anything that may write takes the whole project', () => {
  const policy: Policy = {
    key: 'coder',
    role: 'coder',
    tools: ['Bash'],
    write: 'project',
    mcp: [],
    project: '/p',
    output: '/out',
    protected: [],
    mode: 'manual',
  };
  const writes = (command: string) => projectWrites(policy, 'Bash', { command });
  expect(writes('ls src && git status && grep -rn foo src | head -5 2>/dev/null')).toEqual([]);
  expect(writes('dir src; Get-ChildItem -Recurse | Select-String foo; git.exe status; TYPE a.txt')).toEqual([]);
  expect(writes('npm test')).toEqual(['/p']);
  expect(writes('ls $(touch x)')).toEqual(['/p']);
  expect(writes('git diff --output=patch.txt')).toEqual(['/p']);
  expect(writes('git checkout main')).toEqual(['/p']);
  // A file named in the command comes back resolved, which on Windows puts a drive in front
  expect(writes('cat a > b.txt')).toEqual([path.resolve('/p', 'b.txt')]);
});

test('Windows commands that delete, rename, or copy are read for their targets, nested shells included', () => {
  expect(writeTargets('del a.txt b.txt; Remove-Item -Path c.txt; ri d.txt; Clear-Content e.txt')).toEqual([
    'a.txt',
    'b.txt',
    'c.txt',
    'd.txt',
    'e.txt',
  ]);
  expect(writeTargets('ren notes.md old.md')).toEqual(['notes.md', 'old.md']);
  expect(writeTargets('Rename-Item -Path a.ts -NewName b.ts')).toEqual(['a.ts', 'b.ts']);
  expect(writeTargets('xcopy src dist /E /I; robocopy src out *.ts /MIR; md logs')).toEqual(['dist', 'out', 'logs']);
  expect(writeTargets('Get-Date | Tee-Object -FilePath t.txt; iwr https://x -OutFile y.zip')).toEqual([
    't.txt',
    'y.zip',
  ]);
  expect(writeTargets('cmd /c "echo x > a.txt"; powershell -Command "Set-Content b.txt hi"; bash -c "rm c"')).toEqual([
    'a.txt',
    'b.txt',
    'c',
  ]);
});

test('a checker cannot reach outside its folder by a built path or a name Windows reads as another', () => {
  const policy: Policy = {
    key: 'tester',
    role: 'tester',
    tools: ['Bash', 'Write'],
    write: 'output',
    mcp: [],
    project: path.resolve('/p'),
    output: path.resolve('/p/.out'),
    protected: [path.resolve('/p/.crew')],
    mode: 'manual',
  };
  const shell = (command: string) => checkCall(policy, 'Bash', { command }).kind;
  expect(shell('del src\\a.ts')).toBe('deny');
  expect(shell('Remove-Item src/a.ts')).toBe('deny');
  expect(shell(`echo x > ${path.resolve('/p/.out/a.txt')}`)).toBe('allow');
  expect(shell(`echo x > ${path.resolve('/p/.out')}/%Z%../../src/a.ts`)).toBe('deny');
  expect(shell(`echo x > ${path.resolve('/p/.out')}/\${Z}../../src/a.ts`)).toBe('deny');
  const write = (file: string) => checkCall({ ...policy, write: 'project' }, 'Write', { file_path: file }).kind;
  expect(write(path.resolve('/p/.crew./memory/k.md'))).toBe('deny');
  expect(write(path.resolve('/p/CREW~1/memory/k.md'))).toBe('deny');
  expect(write(path.resolve('/p/a.ts:hidden'))).toBe('deny');
  expect(write(path.resolve('/p/src/a.ts'))).toBe('allow');
  expect(checkCall({ ...policy, write: 'project' }, 'Bash', { command: 'echo x > ~/.crew/crew.db' }).kind).toBe('deny');
});

const coder: Policy = {
  key: 'coder',
  role: 'coder',
  tools: ['Bash', 'Write'],
  write: 'project',
  mcp: [],
  project: path.resolve('/w/p'),
  output: path.resolve('/w/out'),
  protected: [path.resolve('/w/crew.db'), path.resolve('/w/p/.crew')],
  mode: 'manual',
};

test('a file is read from the folder the command moved to, and a folder nobody can tell needs the full path', () => {
  const shell = (command: string) => checkCall(coder, 'Bash', { command }).kind;
  expect(shell('cd /w && rm crew.db')).toBe('deny');
  expect(shell('cd .. && echo x > crew.db')).toBe('deny');
  expect(shell('(cd .crew/wiki && rm a.md)')).toBe('deny');
  expect(shell('bash -c "cd .crew && rm a.md"')).toBe('deny');
  expect(shell('cd "$DIR" && echo x > a.txt')).toBe('deny');
  expect(shell(`cd "$DIR" && echo x > ${path.resolve('/w/p/a.txt')}`)).toBe('allow');
  // A cd that may not have taken leaves the command where it was
  expect(shell('cd src/a; echo x > ../../../crew.db')).toBe('deny');
  expect(shell('cd src/a && echo x > ../b.txt')).toBe('allow');
  expect(shell('cd src && npm test 2>&1 | tail -5')).toBe('allow');
});

test('>& with a name writes that file; with a number it only joins two streams', () => {
  expect(writeTargets('echo x >& a.log; echo y >&b.log; ls 2>&1 >&2 2>&-')).toEqual(['a.log', 'b.log']);
  expect(checkCall(coder, 'Bash', { command: 'echo x >& /w/crew.db' }).kind).toBe('deny');
});

test('a command that names some of its writes and runs a program that may make others takes the whole project', () => {
  const writes = (command: string) => projectWrites(coder, 'Bash', { command });
  expect(writes('mkdir -p gen && node make.js')).toEqual([coder.project]);
  expect(writes('npm test > out.log')).toEqual([coder.project]);
  expect(writes('cd packages && printf new > a.txt')).toEqual([path.resolve('/w/p/packages/a.txt')]);
  expect(writes('cd packages; printf new > a.txt')).toEqual([coder.project]);
  expect(writes('mkdir -p gen && cp a.txt gen/a.txt')).toEqual([
    path.resolve('/w/p/gen'),
    path.resolve('/w/p/gen/a.txt'),
  ]);
  expect(projectWrites(coder, 'WebFetch', { url: 'https://example.com' })).toEqual([]);
});

test('a folder change inside brackets ends with them, and one that may not have taken asks for the full path', () => {
  const check = (command: string) => {
    const v = checkCall(coder, 'Bash', { command });
    return v.kind === 'deny' ? v.reason : v.kind;
  };
  expect(check('(cd /tmp && tar xf a.tgz) && cp /tmp/a b.txt')).toBe('allow');
  expect(check('(cd /tmp && ls); echo ok > r.txt')).toBe('allow');
  expect(check('(cd ../other && git log) > notes.txt')).toBe('allow');
  expect(check('v=$(cd /tmp && ls) && echo $v > r.txt')).toBe('allow');
  expect(check('((cd /w) && rm crew.db)')).toBe('allow');
  expect(check(`cd /tmp; ls; cd ${coder.project}; echo hi > a.txt`)).toBe('allow');
  expect(check('out=`npm test 2>&1`; echo "$out"')).toBe('allow');
  expect(check('find . \\( -name a -o -name b \\) > r.txt')).toBe('allow');
  expect(check('for d in a b; do cd $d && npm test; cd ..; done; echo ok > r.txt')).toBe(
    'write the full path of r.txt',
  );
  expect(check('cd /tmp; echo ok > r.txt')).toBe('write the full path of r.txt');
  for (const command of [
    'v=$(cd /w && rm crew.db)',
    'if true; then cd /w && rm crew.db; fi',
    '! cd nowhere && rm ../crew.db',
    '(cd /w; (ls); rm crew.db)',
    'rm $(find . -name x)',
    '(cd /w && rm crew.db',
  ])
    expect(check(command), command).not.toBe('allow');
});

// On Windows \ parts a path, so a command there is read as it stands
test.skipIf(process.platform === 'win32')('escaped quotes and comments do not hide the writes after them', () => {
  expect(writeTargets("echo 'it'\\''s done' > src/a.ts")).toEqual(['src/a.ts']);
  expect(writeTargets("grep foo src/a.ts # user's code\nrm src/a.ts")).toEqual(['src/a.ts']);
  expect(writeTargets("echo don\\'t; rm src/a.ts")).toEqual(['src/a.ts']);
  expect(writeTargets('echo "a\\"" ; touch /etc/x ; echo "b"')).toEqual(['/etc/x']);
  expect(writeTargets("touch my\\ file it\\'s.txt a#b 'c # d'")).toEqual(['my file', "it's.txt", 'a#b', 'c # d']);
  expect(writeTargets('bash -c "echo \\"a\\" > f.txt"')).toEqual(['f.txt']);
  expect(writeTargets('cp a \\\n  b')).toEqual(['b']);
});

test('the ways agents edit many files are read as the files they name', () => {
  expect(writeTargets("sed -i '' '/debugger/d' src/a.ts")).toEqual(['src/a.ts']);
  expect(writeTargets("sed -i '' 's/foo$/bar/' src/a.ts")).toEqual(['src/a.ts']);
  expect(writeTargets("sed -i .bak 's/foo$/bar/' src/a.ts")).toEqual(['src/a.ts', 'src/a.ts.bak']);
  expect(writeTargets('for f in a b; do touch "$f.txt" ${f}.md; done')).toEqual(['a.txt', 'b.txt', 'a.md', 'b.md']);
  expect(writeTargets('mkdir -p src/{a,b/{c,d}}')).toEqual(['src/a', 'src/b/c', 'src/b/d']);
  const kind = (command: string) => checkCall(coder, 'Bash', { command }).kind;
  expect(kind('for f in src/*.ts; do sed -i "" "s/a/b/" "$f"; done')).toBe('allow');
  expect(kind('for f in a /etc/x; do touch "$f"; done')).toBe('deny');
  expect(kind('for f in a; do f=/etc/x; touch "$f"; done')).toBe('deny');
  expect(kind('for f in $(ls); do touch "$f"; done')).toBe('deny');
  expect(kind('rm {src/a,/etc/x}')).toBe('deny');
  expect(kind(`touch ${'{a,b}'.repeat(30)}`)).toBe('deny');
  for (const hidden of ['FOO=1 touch /etc/x', '/bin/rm /etc/x', 'command rm /etc/x', "bash -lc 'touch /etc/x'"])
    expect(kind(hidden), hidden).toBe('deny');
  // A pattern may stand for any file, so no name is reserved in place of what it matches
  expect(projectWrites(coder, 'Bash', { command: 'rm src/*.ts' })).toEqual([coder.project]);
  expect(projectWrites(coder, 'Bash', { command: "cd src && cat > r.md <<'EOF'\na; b\nEOF\n" })).toEqual([
    path.resolve('/w/p/src/r.md'),
  ]);
});

test.skipIf(process.platform === 'win32')(
  'a character quoted or escaped is part of the name, and one left bare is not',
  () => {
    const writes = (command: string) => projectWrites(coder, 'Bash', { command });
    const at = (file: string) => [path.resolve('/w/p', file)];
    expect(writes('printf x > src/\\(auth\\)/page.tsx')).toEqual(at('src/(auth)/page.tsx'));
    expect(writes("rm 'src/routes/$id.tsx'")).toEqual(at('src/routes/$id.tsx'));
    expect(writes('touch src/routes/\\$id.tsx')).toEqual(at('src/routes/$id.tsx'));
    expect(writes('touch "src/[id]/page.tsx"')).toEqual(at('src/[id]/page.tsx'));
    expect(writes('rm src/step{1..3}.ts')).toEqual([coder.project]);
    expect(writes('rm src/[id]/page.tsx')).toEqual([coder.project]);
    expect(writeTargets('sed -i.bak s/a/b/ src/a.ts')).toEqual(['src/a.ts', 'src/a.ts.bak']);
    expect(writeTargets('bash -c \'touch "$X"\'')).toEqual(['$X']);
    const kind = (command: string) => checkCall(coder, 'Bash', { command }).kind;
    expect(kind('touch "$X/a"')).toBe('deny');
    expect(kind("bash -c 'touch $X/a'")).toBe('deny');
  },
);

test('a loop keeps its words unless the variable is really given another value', () => {
  const kind = (command: string) => checkCall(coder, 'Bash', { command }).kind;
  expect(kind("for f in a.ts b.ts; do sed -i '' 's/read/write/' $f; done")).toBe('allow');
  expect(kind('for f in read.ts b.ts; do rm $f; done')).toBe('allow');
  expect(kind("for f in a.ts; do sed -i '' 's/f=1/f=2/' $f; done")).toBe('allow');
  expect(kind('for f in a; do read f; rm $f; done')).toBe('deny');
  expect(kind('npm test | tee /dev/stderr | tail -3')).toBe('allow');
  for (const command of [
    'cp -t /etc src/a',
    'case $x in a) touch /etc/a;; esac',
    'f() { touch /etc/a; }; f',
    'timeout 5 touch /etc/a',
    'sudo -u root touch /etc/a',
  ])
    expect(kind(command), command).toBe('deny');
});

test('PowerShell option values are not files, and a comma joins several', () => {
  expect(writeTargets('Get-Content a.txt | Out-File -Encoding utf8 b.txt')).toEqual(['b.txt']);
  expect(writeTargets('Set-Content -Encoding utf8 b.txt "x"')).toEqual(['b.txt']);
  expect(writeTargets('New-Item -ItemType File new.ts')).toEqual(['new.ts']);
  expect(writeTargets('New-Item -Path src -Name new.ts -ItemType File')).toEqual([path.join('src', 'new.ts')]);
  expect(writeTargets('Remove-Item -Force a.txt, b.txt')).toEqual(['a.txt', 'b.txt']);
  expect(writeTargets('Remove-Item -Path a.txt,b.txt -Force')).toEqual(['a.txt', 'b.txt']);
  expect(writeTargets('Copy-Item a.txt b.txt -Force')).toEqual(['b.txt']);
});

test('a comment is no part of the command, in PowerShell too', () => {
  const writes = (command: string) => projectWrites({ ...coder, tools: ['PowerShell'] }, 'PowerShell', { command });
  const at = [path.resolve('/w/p/src/b.ts')];
  expect(writes('cp src/a.ts src/b.ts # keep a copy')).toEqual(at);
  expect(writes("ls src # what's there\ncp src/a.ts src/b.ts")).toEqual(at);
});

test('text that is never run does not take the whole project, and text that is does', () => {
  const writes = (command: string) => projectWrites(coder, 'Bash', { command });
  const at = (file: string) => [path.resolve('/w/p', file)];
  expect(writes("cat > README.md <<'EOF'\nRun `npm test`\nEOF")).toEqual(at('README.md'));
  expect(writes('cat > README.md <<"END-X"\nhi > /etc/a\nEND-X')).toEqual(at('README.md'));
  expect(writes('cat > a.md <<EOF\n$(node make.js)\nEOF')).toEqual([coder.project]);
  expect(writes('[ -d src ] || mkdir src')).toEqual(at('src'));
  expect(writes('if ! grep -q x a; then echo x >> a; fi')).toEqual(at('a'));
});

test.skipIf(process.platform === 'win32')(
  'quotes that read escapes, and what a refusal says, are plain to read',
  () => {
    expect(writeTargets("echo $'don\\'t' > /etc/x")).toEqual(['/etc/x']);
    expect(projectWrites(coder, 'Bash', { command: "sed -i 's/`a`/b/' src/a.ts" })).toEqual([
      path.resolve('/w/p/src/a.ts'),
    ]);
    expect(checkCall(coder, 'Bash', { command: 'rm "$DIR/a*"' })).toEqual({
      kind: 'deny',
      reason: 'write the path out instead of $DIR/a*',
    });
  },
);

test('PowerShell short names take lists and options, and its here-strings are only text', () => {
  const writes = (command: string) => projectWrites({ ...coder, tools: ['PowerShell'] }, 'PowerShell', { command });
  const at = (...files: string[]) => files.map((f) => path.resolve('/w/p', f));
  expect(writes('rm a.ts, b.ts -Force')).toEqual(at('a.ts', 'b.ts'));
  expect(writes('mv a.ts,b.ts src')).toEqual(at('a.ts', 'b.ts', 'src'));
  expect(writes('cp a.ts b.ts -ErrorAction Stop')).toEqual(at('b.ts'));
  expect(writes("@'\n# Don't\n<a>/home</a> > $x\n'@ | Set-Content x.md")).toEqual(at('x.md'));
  const ps = (command: string) => checkCall({ ...coder, tools: ['PowerShell'] }, 'PowerShell', { command }).kind;
  expect(ps("@'\n# Don't\n<a>/home</a> > $x\n'@ | Set-Content x.md")).toBe('allow');
  expect(ps("@'\nDon't\n'@ | Set-Content /etc/a.ts")).toBe('deny');
});

test('downloads, links, and perl edits are read as writes, and what a command reads is not', () => {
  expect(writeTargets('curl -sL https://x.dev -o out.json')).toEqual(['out.json']);
  expect(writeTargets('curl -s https://x.dev -o - && wget -qO a.zip https://x.dev')).toEqual(['a.zip']);
  expect(writeTargets('ln -sf a .crew/x')).toEqual(['.crew/x']);
  expect(writeTargets("perl -pi -e 's/a/b/' src/a.ts")).toEqual(['src/a.ts']);
  expect(writeTargets("perl -MList::Util -ne 'print' src/a.ts")).toEqual([]);
  expect(writeTargets("tee out.md <<'EOF'\nx\nEOF")).toEqual(['out.md']);
  expect(writeTargets('cp a b </dev/null')).toEqual(['b']);
  expect(writeTargets('mkdir -m 755 x && touch -r a.ts y')).toEqual(['x', 'y']);
  expect(writeTargets('[[ $a > $b ]] && echo x > c')).toEqual(['c']);
  for (const look of ['cd src && ls', 'cd /w/p && grep -rn foo src | head'])
    expect(projectWrites(coder, 'Bash', { command: look }), look).toEqual([]);
});

test.skipIf(process.platform === 'win32')(
  'a sum compares its numbers, and brackets round commands are still read',
  () => {
    expect(writeTargets('if (( n > 0 )); then ls; fi; echo $((n > 0))')).toEqual([]);
    expect(writeTargets('((cd src) && rm a)')).toEqual(['a']);
  },
);

test('a project under a folder with a short or odd name can be written, but no such name inside it', () => {
  const project = path.resolve('/Users/RUNNER~1/work');
  const policy: Policy = {
    key: 'coder',
    role: 'coder',
    tools: ['Write'],
    write: 'project',
    mcp: [],
    project,
    output: path.resolve('/out'),
    protected: [path.join(project, '.crew')],
    mode: 'manual',
  };
  const write = (file: string) => checkCall(policy, 'Write', { file_path: file }).kind;
  expect(write(path.join(project, 'src', 'a.ts'))).toBe('allow');
  expect(write(path.join(project, '.crew', 'a.md'))).toBe('deny');
  expect(write(path.join(project, 'CREW~1', 'a.md'))).toBe('deny');
  expect(write(path.join(project, 'a.md.'))).toBe('deny');
  expect(write(path.resolve('/Users/RUNNER~1/other/a.ts'))).toBe('deny');
});

test('a very long command is judged at once, so the window does not stop while a pasted file is read', () => {
  const policy: Policy = {
    key: 'coder',
    role: 'coder',
    tools: ['Bash'],
    write: 'project',
    mcp: [],
    project: '/p',
    output: '/out',
    protected: [],
    mode: 'manual',
  };
  const judged = (command: string) => checkCall(policy, 'Bash', { command });
  const pasted = 'QUJDabc0'.repeat(12_500);
  const start = performance.now();
  expect(judged(`echo ${pasted} | base64 -d`).kind).toBe('allow');
  expect(judged(`echo ${pasted}; tools/x.venv/bin/pip install a`).kind).toBe('allow');
  expect(judged(`echo ${pasted}; .venv/bin/pip install a; pip install b`).kind).toBe('deny');
  // Seconds each when the time grew with the square of the length
  expect(performance.now() - start).toBeLessThan(3000);
});
