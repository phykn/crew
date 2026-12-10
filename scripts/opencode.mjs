// The OpenCode 1 the app carries for a computer with none of its own, taken from npm for the package's platform
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = '1.18.33';

export function bundleOpenCode(platform, arch, resources) {
  const os = { darwin: 'darwin', win32: 'windows', linux: 'linux' }[platform];
  if (!os) throw new Error(`No OpenCode build for ${platform}`);
  const name = `opencode-${os}-${arch}`;
  const cache = path.resolve('node_modules', '.cache', 'crew-opencode', `${name}-${VERSION}`);
  const file = platform === 'win32' ? 'opencode.exe' : 'opencode';
  if (!fs.existsSync(path.join(cache, 'package', 'bin', file))) {
    fs.mkdirSync(cache, { recursive: true });
    // npm checks the download against the registry's hash
    const shell = process.platform === 'win32';
    const tarball = execFileSync('npm', ['pack', `${name}@${VERSION}`, '--silent'], { cwd: cache, shell })
      .toString()
      .trim();
    execFileSync('tar', ['-xzf', tarball], { cwd: cache });
    fs.rmSync(path.join(cache, tarball));
  }
  const into = path.join(resources, 'opencode');
  fs.mkdirSync(into, { recursive: true });
  fs.copyFileSync(path.join(cache, 'package', 'bin', file), path.join(into, file));
  fs.chmodSync(path.join(into, file), 0o755);
}
