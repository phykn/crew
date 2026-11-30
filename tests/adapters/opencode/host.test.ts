import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vitest';
import { resetModelCatalog, sharedOpenWorkConfig } from '../../../src/backend/adapters/opencode/host';

let dir: string;

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('drops the cached model catalog and leaves the other state alone', async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'crew-host-'));
  await mkdir(path.join(dir, 'opencode'), { recursive: true });
  const file = path.join(dir, 'opencode', 'opencode.db');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)');
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('models-dev:v2:catalog', '{"body":{}}');
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('models-dev:v2:catalog:meta', '{"etag":"w/1"}');
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('plugin:other', '{"x":1}');
  db.close();

  resetModelCatalog(dir);

  const after = new DatabaseSync(file);
  expect(after.prepare('SELECT key FROM kv ORDER BY key').all()).toEqual([{ key: 'plugin:other' }]);
  after.close();
});

test('skips a state with no database yet without failing', async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'crew-host-'));
  expect(() => resetModelCatalog(dir)).not.toThrow();
});

test('writes the OpenWork providers alone where the run can read them', async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'crew-host-'));
  const from = path.join(dir, 'openwork.json');
  await writeFile(
    from,
    JSON.stringify({ providers: { nvidia: { settings: { apiKey: 'k' } } }, skills: {}, plugins: [] }),
  );
  const into = path.join(dir, 'config');
  expect(sharedOpenWorkConfig(into, from)).toEqual({ OPENCODE_CONFIG_DIR: into });
  const shared = JSON.parse(await readFile(path.join(into, 'opencode.json'), 'utf8'));
  expect(shared).toEqual({ providers: { nvidia: { settings: { apiKey: 'k' } } } });
});

test('runs on its own connections when OpenWork has no providers to share', async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'crew-host-'));
  const from = path.join(dir, 'openwork.json');
  await writeFile(from, JSON.stringify({ skills: {} }));
  expect(sharedOpenWorkConfig(path.join(dir, 'config'), from)).toEqual({});
  expect(sharedOpenWorkConfig(path.join(dir, 'config'), path.join(dir, 'absent.json'))).toEqual({});
});
