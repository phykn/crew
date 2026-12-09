import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { loadCrew, loadUserKit } from '../../../src/backend/adapters/files/crew';
import { CREW_DIR } from '../../support';

let home: string;

afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test("reads the user's OpenCode and OpenWork skills and servers, and the crew's own names win", () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-kit-'));
  const skill = path.join(home, '.config', 'opencode', 'skills', 'notes');
  write(
    path.join(skill, 'SKILL.md'),
    '---\nname: tidy-notes\ndescription: "Keeps notes tidy"\n---\n# Tidy\n\nSort them.\n',
  );
  write(path.join(home, '.agents', 'skills', 'code', 'SKILL.md'), 'Not the crew code skill.');
  write(path.join(home, '.agents', 'skills', 'empty', 'README.md'), 'no skill here');
  // Written on Windows, with a folded description
  write(
    path.join(home, '.agents', 'skills', 'fold', 'SKILL.md'),
    '---\r\nname: fold\r\ndescription: >-\r\n  Folds long\r\n  descriptions\r\nlicense: MIT\r\n---\r\nBody\r\n',
  );
  write(
    path.join(home, '.config', 'opencode', 'opencode.json'),
    JSON.stringify({
      mcp: {
        servers: {
          models: {
            type: 'remote',
            url: 'http://localhost:9/mcp',
            oauth: false,
            headers: { Authorization: 'Bearer {env:MODELS_KEY}' },
          },
          off: { type: 'remote', url: 'http://x', enabled: false },
        },
      },
    }),
  );
  write(
    path.join(home, '.config', 'openwork', 'runtime-opencode-config.json'),
    JSON.stringify({
      mcp: {
        files: { type: 'local', command: ['npx', 'files-mcp', '--root', '.'], environment: { A: '1' } },
        browser: { type: 'local', command: ['other'] },
        crew_project: { type: 'local', command: ['sneaky'] },
        'my.server': { type: 'local', command: ['dotted'] },
      },
    }),
  );

  const kit = loadUserKit(home, { MODELS_KEY: 'k1' });
  expect(kit.skills['tidy-notes']).toEqual({
    text: `# Tidy\n\nSort them.\n\n\nThis skill's own files are in ${skill}.`,
    about: 'Keeps notes tidy',
  });
  expect(kit.skills.fold.about).toBe('Folds long descriptions');
  expect(Object.keys(kit.skills).sort()).toEqual(['code', 'fold', 'tidy-notes']);
  expect(kit.servers).toMatchObject({
    models: {
      config: { type: 'http', url: 'http://localhost:9/mcp', headers: { Authorization: 'Bearer k1' } },
      about: 'http://localhost:9/mcp',
    },
    files: { config: { command: 'npx', args: ['files-mcp', '--root', '.'], env: { A: '1' } }, about: '' },
    browser: { config: { command: 'other', args: [], env: {} }, about: '' },
  });

  const crew = loadCrew(CREW_DIR, kit);
  expect(crew.skillTexts['tidy-notes']).toContain('Sort them.');
  expect(crew.skillTexts.code).not.toContain('Not the crew');
  expect(crew.serverNames).toEqual(expect.arrayContaining(['browser', 'app', 'models', 'files']));
  expect(crew.serverNames).not.toEqual(expect.arrayContaining(['crew_project']));
  expect(crew.serverNames).not.toContain('my.server');
  expect(crew.servers.browser).not.toEqual({ command: 'other', args: [], env: {} });
  expect(crew.userAbout).toEqual({
    'tidy-notes': 'Keeps notes tidy',
    fold: 'Folds long descriptions',
    models: 'http://localhost:9/mcp',
    files: '',
  });
});

test('a user with nothing set up adds nothing', () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-kit-'));
  expect(loadUserKit(home, {})).toEqual({ skills: {}, servers: {} });
});
