// The programs the app carries, each taken from npm for the package's platform
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const OPENCODE = '1.18.33';
const SDK = '@anthropic-ai/claude-agent-sdk';

// npm checks the download against the registry's hash
function fetchPackage(name, version, wanted) {
  const cache = path.resolve('node_modules', '.cache', 'crew-programs', `${name.replace('/', '-')}-${version}`);
  if (!fs.existsSync(path.join(cache, 'package', wanted))) {
    fs.mkdirSync(cache, { recursive: true });
    const shell = process.platform === 'win32';
    const tarball = execFileSync('npm', ['pack', `${name}@${version}`, '--silent'], { cwd: cache, shell })
      .toString()
      .trim();
    execFileSync('tar', ['-xzf', tarball], { cwd: cache });
    fs.rmSync(path.join(cache, tarball));
  }
  return path.join(cache, 'package');
}

function carry(from, file, into) {
  fs.mkdirSync(into, { recursive: true });
  // On APFS a clone takes no time or room, and elsewhere it is a plain copy
  fs.copyFileSync(from, path.join(into, file), fs.constants.COPYFILE_FICLONE);
  fs.chmodSync(path.join(into, file), 0o755);
}

// OpenCode 1, for a computer with none of its own
export function bundleOpenCode(platform, arch, resources) {
  const os = { darwin: 'darwin', win32: 'windows', linux: 'linux' }[platform];
  if (!os) throw new Error(`No OpenCode build for ${platform}`);
  const file = platform === 'win32' ? 'opencode.exe' : 'opencode';
  const into = path.join(resources, 'opencode');
  const built = fetchPackage(`opencode-${os}-${arch}`, OPENCODE, path.join('bin', file));
  carry(path.join(built, 'bin', file), file, into);
  // The platform package carries no licence, which OpenCode's MIT terms ask to ship with it
  fs.copyFileSync(path.join(fetchPackage('opencode-ai', OPENCODE, 'LICENSE'), 'LICENSE'), path.join(into, 'LICENSE'));
}

// The Claude Code the SDK was made with: npm installs it beside the SDK, where a package has nothing for it to find
export function bundleClaude(platform, arch, resources) {
  const file = platform === 'win32' ? 'claude.exe' : 'claude';
  const name = `${SDK}-${platform}-${arch}`;
  const installed = path.resolve('node_modules', name);
  const { version } = JSON.parse(fs.readFileSync(path.resolve('node_modules', SDK, 'package.json'), 'utf8'));
  const from = fs.existsSync(path.join(installed, file)) ? installed : fetchPackage(name, version, file);
  const into = path.join(resources, 'claude');
  carry(path.join(from, file), file, into);
  fs.copyFileSync(path.join(from, 'LICENSE.md'), path.join(into, 'LICENSE.md'));
}
