import path from 'node:path';
import type { Mode, Say } from '../../shared';
import type { Settings } from './crew';

// What one member may do right now; read fresh on every call so a revoked permission applies at once
export type Policy = {
  key: string;
  role: string;
  tools: string[];
  write: Settings['write'];
  // Each MCP server the member holds; read access opens only the server's looking tools
  mcp: { server: string; readTools: string[] | null }[];
  project: string;
  output: string;
  // The app's own record and crew files: a member who could rewrite these could switch the guard off
  protected: string[];
  resolvePath?: (file: string) => string;
  mode: Mode;
};

// An ask also carries a code, so the card the user answers is worded by the window
export type Verdict = { kind: 'allow' } | { kind: 'deny'; reason: string } | { kind: 'ask'; reason: string; say: Say };

// Tools that only read are fine for everyone; the rest must be in the member's own tool list
const READ_ONLY = ['Read', 'Glob', 'Grep', 'LS', 'TodoWrite', 'NotebookRead'];
const SHELLS = ['Bash', 'PowerShell'];

// git options that may stand between git and its subcommand, such as -C . or --no-pager
const GIT = String.raw`\bgit(?:\s+(?:--no-pager|--paginate|-p|-P|--bare|--no-optional-locks|-C\s+\S+|-c\s+\S+|--(?:git-dir|work-tree|namespace)(?:=|\s+)\S+))*`;
const FORBIDDEN: [RegExp, string][] = [
  [
    new RegExp(`${GIT}\\s+(push|clean)\\b|${GIT}\\s+reset\\s+--hard\\b`, 'i'),
    'pushing or throwing away git history needs the user',
  ],
  [
    /\brm\s+(?:-[\w-]+\s+)*(?:-\w*r\w*|--recursive)\b|\b(?:Remove-Item|ri|del|erase)\b[^;&|\n]*\s-r\w*|\b(rmdir|rd|del|erase)\b[^;&|\n]*\s\/s\b|\brmtree\b/i,
    'deleting a folder tree needs the user',
  ],
  [
    /\bnpm\s+(i|install|add)\b[^;&|\n]*\s(-g\b|--global\b|--location(=|\s+)global\b)/i,
    'a global install needs the user',
  ],
  [
    /\bclaude(\.exe)?\s+mcp\s+(add|add-json|add-from-claude-desktop|remove)\b/i,
    'MCP servers are brought in by the user',
  ],
];
// Checkers leave the project as they found it
const CHECKER_FORBIDDEN: [RegExp, string][] = [
  [
    new RegExp(`${GIT}\\s+(stash|checkout|restore|switch|commit|apply|add|rm|mv)\\b`, 'i'),
    'a checker never changes the project',
  ],
];
// A pip install is safe only into a virtual environment named by its path
const VENV_PIP =
  /(?:[\w.-]*[\\/])?\.?venv[\\/](?:Scripts|bin)[\\/](?:python[\d.]*(?:\.exe)?\s+-m\s+pip|pip[\d.]*(?:\.exe)?)\s+install\b/gi;
const SILENT = ['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', 'nul', '$null'];
const EDITS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
// A path the shell builds, such as ~/x, $HOME/x, or a/%X%/b, which cannot be resolved here
const BUILT = /^~|[$%`]/;
// Windows drops a trailing dot or space from a name and reads CREW~1 as a short name and a:b as a hidden stream, so
// such a path reaches a file other than the one it names
const ALIASED = /[. ]$|^[^.]+~\d+(\.[^.]*)?$|:/;
// Programs that run the command text they are given, which is read for writes in turn
const NESTED: Record<string, string[]> = {
  bash: ['-c', '-lc'],
  sh: ['-c', '-lc'],
  zsh: ['-c', '-lc'],
  cmd: ['/c', '/k'],
  powershell: ['-c', '-command'],
  pwsh: ['-c', '-command'],
};

// A file a shell command names, and the folders it may be read from: more than one when the command changes folder in a
// way that may not take, null for a folder its text does not say
type Named = { target: string; from: (string | null)[] };

// Whether \ escapes the next character: not on Windows, where it parts a path and a command may be cmd's or PowerShell's
const escapes = (tool: string) => tool === 'Bash' && path.sep === '/';

function shellWrites(tool: string, cmd: string, project: string) {
  return findWrites(cmd, [project], escapes(tool)).filter((w) => !SILENT.includes(w.target.toLowerCase()));
}

const editTarget = (input: Record<string, unknown>) => String(input.file_path ?? input.notebook_path ?? '');

export function checkCall(policy: Policy, tool: string, input: Record<string, unknown>): Verdict {
  if (tool.startsWith('mcp__')) return checkMcp(policy, tool, input);
  if (READ_ONLY.includes(tool)) return { kind: 'allow' };
  // Where a call would write is settled first: no approval can open a place the role may never write
  const scope = SHELLS.includes(tool)
    ? checkShell(policy, tool, String(input.command ?? ''))
    : EDITS.includes(tool)
      ? checkWrite(policy, path.resolve(policy.project, editTarget(input)))
      : ({ kind: 'allow' } as Verdict);
  if (scope.kind === 'deny') return scope;
  if (!policy.tools.includes(tool))
    return { kind: 'ask', reason: `${tool} is not among the role's tools`, say: { code: 'reason.tool', tool } };
  return scope;
}

function checkMcp(policy: Policy, tool: string, input: Record<string, unknown>): Verdict {
  // Code run by the MCP server itself would pass every check below
  if (tool.endsWith('_unsafe')) return { kind: 'deny', reason: `${tool} runs arbitrary code outside the guard` };
  const server = tool.split('__')[1];
  // The app's own in-process tools are how members report; everyone has them
  if (server === 'crew') return { kind: 'allow' };
  const held = policy.mcp.find((m) => m.server === server);
  if (!held)
    return {
      kind: 'ask',
      reason: `the role does not hold the ${server} MCP server`,
      say: { code: 'reason.server', server },
    };
  const name = tool.split('__').slice(2).join('__');
  if (held.readTools && !held.readTools.includes(name)) {
    return {
      kind: 'ask',
      reason: `${server} is read-only for the role, so ${name} needs approval`,
      say: { code: 'reason.readOnly', server, name },
    };
  }
  const file = input.filename;
  return typeof file === 'string'
    ? checkWrite({ ...policy, write: 'output' }, path.resolve(policy.project, file))
    : { kind: 'allow' };
}

function checkShell(policy: Policy, tool: string, cmd: string): Verdict {
  const pips = cmd.match(/\bpip[\d.]*(?:\.exe)?\s+install\b/gi)?.length ?? 0;
  if (pips > (cmd.match(VENV_PIP)?.length ?? 0))
    return { kind: 'deny', reason: 'installing into the system Python needs the user' };
  const checker = policy.write !== 'project';
  for (const [pattern, reason] of [...FORBIDDEN, ...(checker ? CHECKER_FORBIDDEN : [])]) {
    if (pattern.test(cmd)) return { kind: 'deny', reason };
  }
  for (const { target, from } of shellWrites(tool, cmd, policy.project)) {
    // A path the shell builds cannot be resolved here, so it could reach the app's record from any role
    if (BUILT.test(target)) return { kind: 'deny', reason: `write the path out instead of ${reveal(target)}` };
    for (const dir of from) {
      if (dir === null && !isFull(target)) return { kind: 'deny', reason: `write the full path of ${reveal(target)}` };
      const verdict = checkWrite(policy, resolveTarget(target, dir ?? policy.project, policy.resolvePath));
      if (verdict.kind === 'allow') continue;
      // The command may never write in that folder, so the words ask for the one it means
      if (from.length > 1 && !isFull(target))
        return { kind: 'deny', reason: `write the full path of ${reveal(target)}` };
      return verdict;
    }
  }
  return { kind: 'allow' };
}

function checkWrite(policy: Policy, file: string): Verdict {
  // The folder the user opened may itself lie under such a name; only what follows it is the member's own words
  const home = [policy.project, policy.output].find((dir) => inside(file, dir));
  const named = home ? path.relative(path.resolve(home), path.resolve(file)) : file.slice(path.parse(file).root.length);
  if (named.split(/[\\/]/).some((name) => name !== '.' && name !== '..' && ALIASED.test(name))) {
    return { kind: 'deny', reason: `write ${file} without a trailing dot or space, a ~ short name, or a colon` };
  }
  if (policy.protected.some((p) => insideWrite(policy, file, p))) {
    return { kind: 'deny', reason: `${file} keeps the app's record and crew working; only the user changes it` };
  }
  const allowed = [policy.output, ...(policy.write === 'project' ? [policy.project] : [])];
  if (policy.write === 'none' || !allowed.some((a) => insideWrite(policy, file, a))) {
    return {
      kind: 'deny',
      reason: `${file} is outside where ${policy.role} may write (${policy.write === 'none' ? 'nowhere' : allowed.join(', ')})`,
    };
  }
  return { kind: 'allow' };
}

function insideWrite(policy: Policy, file: string, dir: string) {
  const resolve = policy.resolvePath;
  return resolve && path.isAbsolute(file) ? inside(resolve(file), resolve(dir)) : inside(file, dir);
}

const isFull = (target: string) => path.isAbsolute(target) || path.win32.isAbsolute(target);

function resolveTarget(target: string, cwd: string, real?: (file: string) => string) {
  target = reveal(target);
  if (!path.isAbsolute(target) && path.win32.isAbsolute(target)) return target;
  // Git Bash writes C:\x as /c/x
  const native = path.sep === '\\' ? target.replace(/^\/([a-zA-Z])\//, '$1:/') : target;
  if (!real || path.sep === '\\') return path.resolve(cwd, native);
  // Past a link, .. is the parent of where the link leads, which the text alone does not say
  return native
    .split('/')
    .reduce((at, name) => (name === '..' ? path.dirname(real(at)) : path.join(at, name)), isFull(native) ? '/' : cwd);
}

// Where a shell command writes, as far as its text shows; a script it runs can still write anywhere
export function writeTargets(cmd: string): string[] {
  return [...new Set(findWrites(cmd, ['.'], escapes('Bash')).map((w) => reveal(w.target)))];
}

function findWrites(raw: string, start: (string | null)[], sh: boolean): Named[] {
  const cmd = cleanShell(raw, sh);
  const found: Named[] = [];
  const loops = new Map<string, string[]>();
  const moved = new Map<Scope, (string | null)[]>();
  const folders = (scope: Scope): (string | null)[] =>
    moved.get(scope) ?? (scope.parent ? folders(scope.parent) : start);
  // Joined by && alone, a command runs only where the change of folder before it took; otherwise it may run in any so far
  const sure = !/[;|\n!]|[^&>]&[^&>]/.test(cmd.trim().replace(/"[^"]*"|'[^']*'/g, ''));
  for (const { text, targets, scope } of splitShell(cmd)) {
    const from = folders(scope);
    const add = () =>
      found.push(
        ...targets
          .filter(Boolean)
          .flatMap((t) => spellOut(t, loops, cmd))
          .map((target) => ({ target, from })),
      );
    const words = readWords(text);
    if (!words.length) {
      add();
      continue;
    }
    const [name, ...args] = [programOf(words[0]), ...words.slice(1)];
    if (name === 'for' && args[1] === 'in' && /^\w+$/.test(args[0]))
      loops.set(args[0], [...(loops.get(args[0]) ?? []), ...args.slice(2)]);
    const plain = args.filter((w) => !w.startsWith('-'));
    const { option, operands } = readCmdlet(args);
    // PowerShell has these short names too, with its own options and lists
    const named = sh ? plain : operands.flat();
    // cmd's own options start with a slash, which a Unix path does too, so only short ones are taken for options
    const files = named.filter((w) => !/^\/[a-z0-9]{1,4}(:\S*)?$/i.test(w));
    const nested = NESTED[name]?.find((flag) => args.some((w) => w.toLowerCase() === flag));
    if (nested) {
      const at = args.findIndex((w) => w.toLowerCase() === nested);
      found.push(...findWrites(reveal(args.slice(at + 1).join(' ')), from, sh));
    }
    // PowerShell names its output file in an option on many commands
    for (const at of ['-filepath', '-outfile', '-destinationpath']) {
      const value = readOption(args, [at]);
      if (value) targets.push(value);
    }
    // macOS's sed takes the backup's ending as a word of its own, often an empty one
    const edited = /^(\.\w+)?$/.test(plain[0] ?? '-') ? plain.slice(1) : plain;
    if (name === 'tee') targets.push(...plain);
    else if (name === 'sed' && args.some((w) => /^-[a-zA-Z]*i\S*$|^--in-place/.test(w))) {
      const scripts = args.flatMap((w, n) => (['-e', '-f'].includes(w) ? [args[n + 1]] : []));
      const names = scripts.length ? edited.filter((w) => !scripts.includes(w)) : edited.slice(1);
      // The backup it keeps under another ending is a write too
      const ending =
        args.map((w) => /^(?:-[a-zA-Z]*?i|--in-place=)(\.\S+)$/.exec(w)?.[1]).find(Boolean) ??
        (edited === plain ? '' : plain[0]);
      targets.push(...names, ...(ending ? names.map((n) => n + ending) : []));
    } else if (['cp', 'copy', 'cpi', 'mv', 'move', 'mi', 'touch', 'mkdir'].includes(name) && named.length) {
      // A mode, a date, or the file a date is copied from
      const taken = args.flatMap((w, n) => (/^-[mdrt]$/.test(w) ? [args[n + 1]] : []));
      // -t names the folder first, before what goes into it
      const into =
        readOption(args, ['-t', '--target-directory']) ??
        args.find((w) => w.startsWith('--target-directory='))?.slice(19);
      if (into && ['cp', 'mv'].includes(name)) targets.push(into);
      // A move changes both ends: the source disappears and the destination appears
      const moved = ['mv', 'move', 'mi'].includes(name) ? named : [named.at(-1)!];
      targets.push(...(['touch', 'mkdir'].includes(name) ? named.filter((w) => !taken.includes(w)) : moved));
    } else if (name === 'curl' || name === 'wget') {
      const flag = name === 'curl' ? /^(?:-[a-zA-Z]*o|--output)$/ : /^(?:-[a-zA-Z]*O|--output-document)$/;
      targets.push(...args.flatMap((w, n) => (flag.test(w) && args[n + 1] !== '-' ? [args[n + 1] ?? ''] : [])));
    } else if (name === 'ln' && plain.length > 1) {
      targets.push(plain.at(-1)!);
    } else if (name === 'perl' && args.some((w) => /^-[pnwlae0]*i/.test(w))) {
      const scripts = args.flatMap((w, n) => (/^-[pnwlai0]*e$/.test(w) ? [n + 1] : []));
      targets.push(...args.filter((w, n) => !w.startsWith('-') && !scripts.includes(n)));
    } else if (['copy-item', 'move-item'].includes(name)) {
      targets.push(...(option('-destination') ?? operands[1] ?? []));
      if (name === 'move-item') targets.push(...(option('-path', '-literalpath') ?? operands[0] ?? []));
    } else if (['new-item', 'ni'].includes(name)) {
      const at = option('-path') ?? operands[0] ?? ['.'];
      targets.push(...(option('-name')?.flatMap((n) => at.map((dir) => path.join(dir, n))) ?? at));
    } else if (
      'out-file set-content sc add-content ac tee-object clear-content clc remove-item ri'.split(' ').includes(name)
    ) {
      targets.push(...(option('-path', '-filepath', '-literalpath') ?? operands[0] ?? []));
    } else if (['rm', 'del', 'erase', 'rmdir', 'rd', 'md', 'unlink'].includes(name)) {
      targets.push(...files);
    } else if (['ren', 'rename', 'rni', 'rename-item'].includes(name)) {
      // The new name is a name in the source's own folder
      const from = readOption(args, ['-path', '-literalpath']) ?? files[0];
      const to = readOption(args, ['-newname']) ?? files[from === files[0] ? 1 : 0];
      if (from) targets.push(from);
      if (from && to) targets.push(path.join(path.dirname(from), to));
    } else if (['xcopy', 'robocopy'].includes(name) && files.length > 1) {
      targets.push(files[1]);
    }
    add();
    if (MOVES.includes(name)) {
      const to = plain.find((w) => w.toLowerCase() !== '/d');
      const last = from.at(-1)!;
      const known = to && to !== '-' && name !== 'popd' && !BUILT.test(to) && (last !== null || isFull(to));
      const next = known ? resolveTarget(to, last ?? '') : null;
      // The folder it started in is there, so a move back to it always takes
      moved.set(scope, sure || (next && next === start[0]) ? [next] : [...new Set([...from, next])]);
    }
  }
  return found;
}

const programOf = (word: string) =>
  word
    .toLowerCase()
    .replace(/^(\/usr(\/local)?)?\/bin\//, '')
    .replace(/\.exe$/, '');

// Each path a target stands for: one per name in {a,b}, and per word of the loop whose variable it is built from
function spellOut(target: string, loops: Map<string, string[]>, cmd: string): string[] {
  let all = [target];
  for (const [name, words] of loops) {
    // Given another value on the way, the variable is no longer only the loop's
    const given = `(?:^|[\\s;&|(])${name}=|(?:^|[;&|(\\n]|\\b(?:do|then|else|if|while|until)\\b)\\s*(?:IFS=\\S*\\s+)?read\\s`;
    if (new RegExp(given).test(cmd.replace(/"[^"]*"|'[^']*'/g, ''))) continue;
    const variable = new RegExp(`\\$(?:${name}(?!\\w)|\\{${name}\\})`, 'g');
    all = all.flatMap((t) => (t.search(variable) < 0 ? [t] : words.map((w) => t.replace(variable, () => w))));
  }
  for (let n = 0; n < all.length; n++) {
    const [, before, names, after] = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s.exec(all[n]) ?? [];
    if (names === undefined) continue;
    all.splice(n--, 1, ...names.split(',').map((name) => before + name + after));
    // More than anyone writes by hand is left as a path nobody can read
    if (all.length > 500) return ['$'];
  }
  return all;
}

// A command in (a group) or $(another) moves folders for itself alone
type Scope = { parent: Scope | null };

// Words that may stand before a command's name
const LEAD =
  /^(?:[\s{]+|(?:do|then|else|elif|if|while|until|time|command|env|nohup|sudo(?:\s+-u\s+\S+)?|timeout\s+\S+|case\s+\S+\s+in|[^\s()]+\)|\w+\s*\(\)|!|\w+=(?:"[^"]*"|'[^']*'|[^\s"'()`])*)(?=\s))+/;

// A character the shell takes as itself, escaped or quoted, stands as one nobody types until its path is read, so it is
// never taken for the quote, variable, or pattern it looks like
const PLAIN = `'" ()$;&|<>*?[]{}~\``;
const plainly = (c: string) => (PLAIN.includes(c) ? String.fromCharCode(0xe000 + PLAIN.indexOf(c)) : c);
const reveal = (word: string) => word.replace(/[\uE000-\uE0FF]/g, (c) => PLAIN[c.charCodeAt(0) - 0xe000] ?? c);

// The line that opens a heredoc, the mark that quotes its name, and its body
const HEREDOC = /(?<!<)(<<-?\s*(\\?['"]?)([\w.-]+)['"]?[^\n]*)\n([\s\S]*?\n)?\s*\3[ \t]*(?=\n|$)/g;

// The command without what is only text: heredoc bodies, comments, and the escapes that would unpair its quotes
function cleanShell(cmd: string, sh: boolean) {
  cmd = cmd.replace(HEREDOC, '$1');
  // PowerShell's here-strings are text too, though one in double quotes runs the $(...) in it
  if (!sh)
    cmd = cmd.replace(/@(['"])[ \t]*\r?\n([\s\S]*?\n)?\1@/g, (_, q, body) =>
      q === '"' && body?.includes('$(') ? '"$()"' : "''",
    );
  let out = '';
  let quote: string | null = null;
  // $'...' reads escapes, which plain single quotes do not
  let ansi = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const next = cmd[i + 1] ?? '';
    const sum =
      sh && !quote && /[$(]/.test(c) ? /^\$?\(\([\w\s$+\-*/%<>=!&|?:,]*\)\)/.exec(cmd.slice(i, i + 200)) : null;
    if (sum) {
      // Its > compares two numbers
      out += c === '$' ? '$_' : ':';
      i += sum[0].length - 1;
    } else if (sh && c === '\\' && (quote !== "'" || ansi)) {
      i++;
      if (next === '\n') out += quote ? '' : ' ';
      else out += (quote && !ansi ? '"$`' : PLAIN).includes(next) && next ? plainly(next) : c + next;
    } else if (quote) {
      if (c === quote) quote = null;
      out += sh && quote && (quote === "'" ? '$`*?[]{}~' : '*?[]{}~').includes(c) ? plainly(c) : c;
    } else if (c === '#' && /^$|[\s;&|(]/.test(cmd[i - 1] ?? '')) {
      while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++;
    } else {
      out += c;
      if (c === '"' || c === "'") {
        quote = c;
        ansi = c === "'" && cmd[i - 1] === '$';
      }
    }
  }
  return out;
}

// The commands in a cleaned line, each with the files its redirects write
function splitShell(cmd: string) {
  const segments: { text: string; targets: string[]; scope: Scope }[] = [];
  // Each open bracket, with the command it cut into; null for one that is only part of a word
  const open: ({ text: string; targets: string[]; scope: Scope } | null)[] = [];
  let scope: Scope = { parent: null };
  let targets: string[] = [];
  let text = '';
  const end = () => {
    segments.push({ text: text.replace(LEAD, ''), targets, scope });
    text = '';
    targets = [];
  };
  const close = () => {
    const outer = open.pop();
    if (!outer) return false;
    end();
    ({ text, targets, scope } = outer);
    return true;
  };
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote) {
      text += c;
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      text += c;
    } else if (c === '<' && cmd[i + 1] !== '(') {
      // What a command reads is not among the files it names
      i += /^<{1,3}[-&]?[ \t]*(?:"[^"]*"|'[^']*'|[^\s;&|<>()])*/.exec(cmd.slice(i))![0].length - 1;
      text += ' ';
    } else if (c === '>' && /^\[\[\s/.test(text.replace(LEAD, ''))) {
      text += c;
    } else if (c === '>') {
      i = readRedirect(cmd, i, targets) - 1;
      text = text.replace(/(^|\s)[\d&]$/, '$1') + ' ';
    } else if (c === '(') {
      const within = /[$<>]/.test(cmd[i - 1] ?? '');
      if (within || !text.replace(LEAD, '')) {
        // What it prints stands in the outer command as a path nobody can read
        open.push({ text: within ? `${text}()` : text, targets, scope });
        [text, targets, scope] = ['', [], { parent: scope }];
      } else {
        open.push(null);
        text += c;
      }
    } else if (c === ')') {
      if (!close()) text += c;
    } else if (';|\n'.includes(c) || (c === '&' && cmd[i - 1] !== '>' && cmd[i + 1] !== '>')) {
      end();
    } else text += c;
  }
  while (open.length) close();
  end();
  return segments;
}

function readRedirect(cmd: string, i: number, targets: string[]) {
  i += cmd[i + 1] === '>' ? 2 : 1;
  if (cmd[i] === '|') i++;
  if (cmd[i] === '&') {
    // >&2 and >&- only join or close a stream; >& with a name writes that file
    const stream = /^(\d+-?|-)(?=[\s;&|<>()`]|$)/.exec(cmd.slice(i + 1, i + 9));
    i++;
    if (stream) return i + stream[0].length;
  }
  while (cmd[i] === ' ' || cmd[i] === '\t') i++;
  // A closing parenthesis ends the target, as in $(cmd 2>/dev/null)
  const [word] = /^(?:"[^"]*"|'[^']*'|[^\s;&|<>()])*/.exec(cmd.slice(i))!;
  targets.push(unquote(word));
  return i + word.length;
}

function readWords(segment: string) {
  return (segment.match(/(?:"[^"]*"|'[^']*'|\S)+/g) ?? []).map(unquote);
}

const unquote = (word: string) => word.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b).replace(/^["']|["']$/g, '');

// PowerShell options whose value is a word of its own, not a file
const VALUED =
  '-encoding -itemtype -type -value -erroraction -ea -filter -include -exclude -name -inputobject -width -delimiter -stream'.split(
    ' ',
  );

// A PowerShell command's named and positional arguments, each a list, since a comma joins several values into one
function readCmdlet(args: string[]) {
  const lists: string[][] = [];
  let joined = false;
  for (const word of args) {
    // Git Bash's {a,b} is one word, spelled out later
    const values = word.includes('{') ? [word] : word.split(',').filter(Boolean);
    if (joined || (word.startsWith(',') && lists.length)) lists.at(-1)!.push(...values);
    else lists.push(values);
    joined = word.endsWith(',');
  }
  const named = (list?: string[]) => list?.[0]?.toLowerCase() ?? '';
  return {
    option: (...names: string[]) => {
      const at = lists.findIndex((l) => names.includes(named(l)));
      return at >= 0 ? lists[at + 1] : undefined;
    },
    operands: lists.filter((l, n) => !named(l).startsWith('-') && !VALUED.includes(named(lists[n - 1]))),
  };
}

function readOption(args: string[], names: string[]) {
  const at = args.findIndex((w) => names.includes(w.toLowerCase()));
  return at >= 0 ? args[at + 1] : undefined;
}

// The project paths a call writes, or the whole project when the command's text does not say
export function projectWrites(policy: Policy, tool: string, input: Record<string, unknown>): string[] {
  if (policy.write !== 'project' || READ_ONLY.includes(tool) || tool.startsWith('mcp__')) return [];
  const inProject = (f: string) => insideWrite(policy, f, policy.project);
  if (EDITS.includes(tool)) return [resolveTarget(editTarget(input), policy.project)].filter(inProject);
  if (!SHELLS.includes(tool)) return [];
  const cmd = String(input.command ?? '');
  const files = shellWrites(tool, cmd, policy.project);
  if (!files.length && madeOf(tool, cmd, [...LOOKING, ...MOVES])) return [];
  // One program beside the named files that may write others, or a file whose folder is not sure, takes it all
  const all =
    files.length && madeOf(tool, cmd, NAMING) && files.every((f) => f.from.length === 1 && f.from[0] !== null);
  // A pattern stands for files the text does not list
  if (!all || files.some((f) => BUILT.test(f.target) || /[*?[{]/.test(f.target))) return [policy.project];
  return files.map((f) => resolveTarget(f.target, f.from[0]!, policy.resolvePath)).filter(inProject);
}

// sh's, then cmd's and PowerShell's
const LOOKING =
  'ls cat head tail grep rg wc pwd echo tree stat file which dir type findstr where get-childitem gci get-content gc select-string sls test-path get-item gi get-location gl resolve-path measure-object write-output'.split(
    ' ',
  );

const MOVES = ['cd', 'chdir', 'pushd', 'popd', 'set-location', 'sl'];
// Programs whose every write findWrites reads from their words
const NAMING = [
  ...LOOKING,
  ...MOVES,
  ...'[ [[ test true false : date export set exit for done fi esac } printf tee sed cp copy cpi mv move mi touch mkdir md rm del erase rmdir rd unlink ren rename rni rename-item copy-item move-item new-item ni out-file set-content sc add-content ac tee-object clear-content clc remove-item ri xcopy robocopy'.split(
    ' ',
  ),
];

// Whether a command runs only these programs, so one that looks around does not hold the project from other tasks
function madeOf(tool: string, cmd: string, programs: string[]) {
  // A command run inside another, such as $(touch x), could write anything
  const runs = /\$\(|`|<\(/;
  const clean = cleanShell(cmd, escapes(tool));
  // A heredoc whose name is not quoted runs what its body holds; a quoted one is only text
  if (runs.test(clean) || [...cmd.matchAll(HEREDOC)].some(([, , mark, , body]) => !mark && runs.test(body ?? '')))
    return false;
  return splitShell(clean).every(({ text }) => {
    const [word, sub, ...rest] = readWords(text);
    if (!word) return true;
    const name = programOf(word);
    if (name === 'git')
      return ['status', 'log', 'diff', 'show'].includes(sub) && !rest.some((w) => w.startsWith('--output'));
    return programs.includes(name);
  });
}

export function inside(file: string, dir: string) {
  if (!path.isAbsolute(file) && path.win32.isAbsolute(file)) return false;
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  // A name that merely starts with dots, such as ..env, is still inside
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}
