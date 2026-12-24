import { expect, test } from 'vitest';
import { actOf } from '../../src/backend/domain/activity';

const at = '/w/shop';

test('a tool call is told as what the member is doing: a file by its place in the project, a command by its first line', () => {
  expect(actOf('Read', { file_path: '/w/shop/src/login.tsx' }, at)).toEqual({ kind: 'read', what: 'src/login.tsx' });
  expect(actOf('Edit', { file_path: 'src/a.ts' }, at)).toEqual({ kind: 'edit', what: 'src/a.ts' });
  expect(actOf('Write', { file_path: '/elsewhere/out/r.md' }, at)).toEqual({ kind: 'write', what: 'r.md' });
  expect(actOf('Bash', { command: 'npm test\nrm x' }, at)).toEqual({ kind: 'shell', what: 'npm test' });
  expect(actOf('Bash', { command: 'x'.repeat(200) }, at)!.what).toHaveLength(80);
  expect(actOf('Grep', { pattern: 'login' }, at)).toEqual({ kind: 'search', what: 'login' });
});

test("the app's own tools go by what they do, a server's by its name, and bookkeeping says nothing", () => {
  expect(actOf('mcp__crew__wiki_read', { title: '배포' }, at)).toEqual({ kind: 'wiki', what: '배포' });
  expect(actOf('mcp__crew__remember', { text: 'long words' }, at)).toEqual({ kind: 'note', what: '' });
  expect(actOf('mcp__crew__ask_member', { role: 'coder', question: 'q' }, at)).toEqual({ kind: 'ask', what: 'coder' });
  expect(actOf('StructuredOutput', { summary: 's' }, at)).toEqual({ kind: 'report', what: '' });
  expect(actOf('mcp__linear__list_issues', { query: 'q' }, at)).toEqual({ kind: 'tool', what: 'linear list_issues' });
  for (const quiet of ['TodoWrite', 'ToolSearch', 'mcp__crew__ask_user']) expect(actOf(quiet, {}, at)).toBeNull();
  // A call with none of what it should carry still says its kind
  expect(actOf('Read', {}, at)).toEqual({ kind: 'read', what: '' });
});
