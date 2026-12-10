// The OpenCode 1 the app carries for a computer with none of its own, taken from npm for the package's platform
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const VERSION = '1.18.33';

// npm checks the download against the registry's hash
function fetchPackage(name, wanted) {
  const cache = path.resolve('node_modules', '.cache', 'crew-opencode', `${name}-${VERSION}`);
  if (!fs.existsSync(path.join(cache, 'package', wanted))) {
    fs.mkdirSync(cache, { recursive: true });
    const shell = process.platform === 'win32';
    const tarball = execFileSync('npm', ['pack', `${name}@${VERSION}`, '--silent'], { cwd: cache, shell })
      .toString()
      .trim();
    execFileSync('tar', ['-xzf', tarball], { cwd: cache });
    fs.rmSync(path.join(cache, tarball));
  }
  return path.join(cache, 'package', wanted);
}

export function bundleOpenCode(platform, arch, resources) {
  const os = { darwin: 'darwin', win32: 'windows', linux: 'linux' }[platform];
  if (!os) throw new Error(`No OpenCode build for ${platform}`);
  const file = platform === 'win32' ? 'opencode.exe' : 'opencode';
  const into = path.join(resources, 'opencode');
  fs.mkdirSync(into, { recursive: true });
  fs.copyFileSync(fetchPackage(`opencode-${os}-${arch}`, path.join('bin', file)), path.join(into, file));
  fs.chmodSync(path.join(into, file), 0o755);
  // The platform package carries no licence, which OpenCode's MIT terms ask to ship with it
  fs.copyFileSync(fetchPackage('opencode-ai', 'LICENSE'), path.join(into, 'LICENSE'));
}
