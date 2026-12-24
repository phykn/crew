import path from 'node:path';

// What a member is doing this moment, read from the tool call it just made; the window words the kind and adds the rest
export type Act = {
  kind: 'read' | 'search' | 'write' | 'edit' | 'shell' | 'web' | 'wiki' | 'note' | 'ask' | 'report' | 'tool';
  what: string;
};

// A command or an address is cut here, since only its start says what it is
const LONGEST = 80;
const KINDS: Record<string, [Act['kind'], string]> = {
  Read: ['read', 'file_path'],
  NotebookRead: ['read', 'notebook_path'],
  Glob: ['search', 'pattern'],
  Grep: ['search', 'pattern'],
  LS: ['search', 'path'],
  Write: ['write', 'file_path'],
  Edit: ['edit', 'file_path'],
  MultiEdit: ['edit', 'file_path'],
  NotebookEdit: ['edit', 'notebook_path'],
  Bash: ['shell', 'command'],
  PowerShell: ['shell', 'command'],
  WebFetch: ['web', 'url'],
  WebSearch: ['web', 'query'],
  // The app's own tools, whatever server a run holds them in
  wiki_read: ['wiki', 'title'],
  wiki_write: ['wiki', 'title'],
  wiki_delete: ['wiki', 'title'],
  remember: ['note', ''],
  ask_peer: ['ask', 'role'],
  ask_member: ['ask', 'role'],
  // The tool a run hands its structured answer in with
  StructuredOutput: ['report', ''],
  crew_result: ['report', ''],
};
// Bookkeeping the user has no use for; the last real act stays on screen
const SILENT = ['TodoWrite', 'ToolSearch', 'TaskOutput', 'ask_user', 'app_find_actions'];

const FILES: Act['kind'][] = ['read', 'write', 'edit'];

export function actOf(tool: string, input: Record<string, unknown>, root: string): Act | null {
  const [, server, own] = tool.match(/^mcp__(.+?)__(.+)$/) ?? [];
  const name = own ?? tool;
  if (SILENT.includes(name)) return null;
  const known = KINDS[name];
  if (!known) return { kind: 'tool', what: server ? `${server} ${own}` : tool };
  const [kind, field] = known;
  const value = String((field && input[field]) || '')
    .trim()
    .split('\n')[0];
  if (FILES.includes(kind)) return { kind, what: within(root, value) };
  return { kind, what: value.length > LONGEST ? `${value.slice(0, LONGEST - 1)}…` : value };
}

// A file inside the project goes by its place in it, any other by its name alone
function within(root: string, file: string) {
  const rel = path.relative(root, path.resolve(root, file));
  return (rel.startsWith('..') || path.isAbsolute(rel) ? path.basename(file) : rel).replaceAll('\\', '/');
}
