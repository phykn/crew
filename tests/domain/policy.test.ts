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
