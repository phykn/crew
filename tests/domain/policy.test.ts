import path from 'node:path';
import { expect, test } from 'vitest';
import { type Policy, projectWrites, writeTargets } from '../../src/backend/domain/policy';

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
  // Paths come back resolved, which on Windows puts a drive in front
  const project = path.resolve('/p');
  expect(writes('npm test')).toEqual([project]);
  expect(writes('ls $(touch x)')).toEqual([project]);
  expect(writes('git diff --output=patch.txt')).toEqual([project]);
  expect(writes('git checkout main')).toEqual([project]);
  expect(writes('cat a > b.txt')).toEqual([path.join(project, 'b.txt')]);
});
