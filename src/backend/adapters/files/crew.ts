import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Crew, type UserKit } from '../../domain/crew';

const read = (...p: string[]) => fs.readFileSync(path.join(...p), 'utf-8');
const json = (...p: string[]) => JSON.parse(read(...p));

// The crew folder shipped with the app, read once at startup, with the user's own skills and servers beside it
export function loadCrew(dir: string, user?: UserKit) {
  return new Crew(
    {
      agents: json(dir, 'agents.json'),
      instructions: Object.fromEntries(
        fs
          .readdirSync(path.join(dir, 'agents'))
          .filter((f) => f.endsWith('.md'))
          .map((f) => [f.slice(0, -3), read(dir, 'agents', f)]),
      ),
      rules: read(dir, 'RULES.md'),
      mcp: json(dir, 'mcp.json'),
      skills: Object.fromEntries(
        fs.readdirSync(path.join(dir, 'skills')).map((name) => [name, read(dir, 'skills', name, 'SKILL.md')]),
      ),
      workflows: fs
        .readdirSync(path.join(dir, 'workflows'))
        .filter((f) => f.endsWith('.json'))
        .map((f) => json(dir, 'workflows', f)),
    },
    user,
  );
}

// The skills and MCP servers the user set up for OpenCode or OpenWork, read where those apps keep them
export function loadUserKit(home = os.homedir(), env = process.env): UserKit {
  const config = env.XDG_CONFIG_HOME ?? path.join(home, '.config');
  const openWork = path.join(home, '.config', 'openwork');
  const parse = (file: string) => {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return value && typeof value === 'object' ? value : {};
    } catch {
      // No such config, or one that cannot be read: it adds nothing
      return {};
    }
  };
  const roots = [
    path.join(config, 'opencode', 'skills'),
    path.join(config, 'opencode', 'skill'),
    path.join(home, '.agents', 'skills'),
    path.join(home, '.agent', 'skills'),
    // OpenWork 2 lists the folders it takes skills from
    ...[parse(path.join(openWork, 'opencode-v2', 'state', 'config', 'opencode.json')).skills ?? []]
      .flat()
      .filter((root): root is string => typeof root === 'string'),
  ];
  const skills: UserKit['skills'] = {};
  for (const root of roots) {
    for (const entry of readDir(root)) {
      const folder = path.join(root, entry);
      const file = path.join(folder, 'SKILL.md');
      let text: string;
      try {
        text = fs.readFileSync(file, 'utf-8');
      } catch {
        continue;
      }
      const { name, about, body } = readSkill(text);
      const key = name || entry;
      skills[key] ??= { text: `${body}\n\nThis skill's own files are in ${folder}.`, about };
    }
  }
  const servers: UserKit['servers'] = {};
  for (const file of [
    path.join(config, 'opencode', 'opencode.json'),
    path.join(openWork, 'runtime-opencode-config.json'),
  ]) {
    const mcp = parse(file).mcp ?? {};
    // OpenCode 1 keeps servers under mcp, OpenCode 2 under mcp.servers
    for (const [name, entry] of Object.entries<Record<string, unknown>>(mcp.servers ?? mcp)) {
      const server = toServer(fillEnv(entry, env));
      if (server) servers[name] ??= { config: server, about: typeof entry.url === 'string' ? entry.url : '' };
    }
  }
  return { skills, servers };
}

function readDir(dir: string) {
  try {
    return fs.readdirSync(dir);
  } catch {
    // A folder the user never made holds no skills
    return [];
  }
}

// A SKILL.md starts with a name and a description between --- lines, which the crew shows rather than prompts
function readSkill(text: string) {
  const head = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const lines = head ? head[1].split(/\r?\n/) : [];
  const field = (key: string) => {
    const at = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (at < 0) return undefined;
    const value = lines[at].slice(key.length + 1).trim();
    // A YAML block (> folds lines into one, | keeps them) continues on the indented lines below
    if (/^[>|][+-]?$/.test(value)) {
      const block = [];
      for (const line of lines.slice(at + 1)) {
        if (line.trim() && !/^\s/.test(line)) break;
        block.push(line.trim());
      }
      return block.join(value.startsWith('>') ? ' ' : '\n').trim();
    }
    return value.replace(/^(['"])(.*)\1$/, '$2');
  };
  return {
    name: field('name') ?? '',
    about: field('description') ?? '',
    body: head ? text.slice(head[0].length) : text,
  };
}

// OpenCode fills {env:NAME} from its own environment, which crew does not hand its runs, so crew fills it first
export function fillEnv<T>(value: T, env: NodeJS.ProcessEnv = process.env): T {
  if (typeof value === 'string')
    return value.replace(/\{env:([^}]+)\}/g, (_, name: string) => env[name.trim()] ?? '') as T;
  if (Array.isArray(value)) return value.map((item) => fillEnv(item, env)) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillEnv(item, env)])) as T;
  return value;
}

// OpenCode's server entry in the form the crew starts servers from, or nothing for one turned off or unknown
function toServer(entry: Record<string, unknown>) {
  if (!entry || typeof entry !== 'object' || entry.enabled === false) return undefined;
  if (entry.type === 'remote' && typeof entry.url === 'string') {
    return { type: 'http', url: entry.url, headers: entry.headers ?? {} };
  }
  if (entry.type === 'local') {
    const [command, ...args] = [entry.command, entry.args ?? []].flat();
    if (typeof command !== 'string') return undefined;
    return { command, args: args.map(String), env: entry.environment ?? entry.env ?? {} };
  }
  return undefined;
}
