import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { loginEnv, withLoginEnv } from '../../../src/backend/adapters/files/env';

test.skipIf(process.platform === 'win32')(
  "reads what the login shell exports, past whatever it prints, and keeps the app's own settings but the PATH",
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'crew-env-'));
    try {
      // A login shell that talks on start and exports a key and a PATH of its own
      const shell = path.join(dir, 'shell');
      await writeFile(
        shell,
        `#!/bin/sh\necho welcome\necho "$2" > "$0.asked"\nexport CREW_SHELL_KEY=from-shell CREW_LINES='a=1\nb' PATH=/shell/bin:/usr/bin:/bin\nexec /bin/sh -c "$2"\n`,
      );
      await chmod(shell, 0o755);
      const login = await loginEnv(shell);
      expect(login).toMatchObject({
        CREW_SHELL_KEY: 'from-shell',
        PATH: '/shell/bin:/usr/bin:/bin',
      });
      expect(login.CREW_LINES).toBe('a=1\nb');
      // A packaged app cannot run as Node, so running its own program here would open the app again without end
      expect(await readFile(`${shell}.asked`, 'utf8')).not.toContain(process.execPath);
      const env: NodeJS.ProcessEnv = { PATH: '/usr/bin', HOME: '/app-home' };
      withLoginEnv(env, { ...login, HOME: '/shell-home' });
      expect(env).toMatchObject({
        PATH: '/shell/bin:/usr/bin:/bin',
        HOME: '/app-home',
        CREW_SHELL_KEY: 'from-shell',
      });
      // A shell that cannot run gives nothing rather than failing the start
      expect(await loginEnv(path.join(dir, 'absent'))).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'a login shell that hangs is given up, even one that shrugs off the polite signal, and one that leaves something running is not waited for',
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'crew-env-'));
    try {
      const shell = async (name: string, text: string) => {
        const file = path.join(dir, name);
        await writeFile(file, `#!/bin/sh\n${text}\n`);
        await chmod(file, 0o755);
        return file;
      };
      const since = Date.now();
      expect(await loginEnv(await shell('hangs', `trap '' TERM\nwhile :; do sleep 1; done`), 300)).toEqual({});
      expect(Date.now() - since).toBeLessThan(2000);
      const agent = await shell('agent', 'sleep 4 &\nexport CREW_SHELL_KEY=kept\nexec /bin/sh -c "$2"');
      expect(await loginEnv(agent)).toMatchObject({ CREW_SHELL_KEY: 'kept' });
      expect(Date.now() - since).toBeLessThan(3000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
