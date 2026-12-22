import type { ForgeConfig } from '@electron-forge/shared-types';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerPKG } from '@electron-forge/maker-pkg';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { bundleOpenCode } from './scripts/opencode.mjs';

const config: ForgeConfig = {
  outDir: 'build',
  packagerConfig: {
    asar: true,
    // The title bar's campfire, drawn from the same paths as TitleBar.tsx; icon.ico on Windows, icon.icns on macOS
    icon: 'assets/icon',
    // The crew's rules and definitions are read at runtime from resources/crew
    extraResource: ['crew'],
  },
  rebuildConfig: {},
  hooks: {
    // buildPath is resources/app, so the program lands beside it in resources/opencode
    packageAfterCopy: async (_config, buildPath, _electron, platform, arch) =>
      bundleOpenCode(platform, arch, path.dirname(buildPath)),
    // Windows packages one folder, so its contents are lifted into build itself and the app is build/crew.exe; the macOS
    // package stays in its folder, where its makers look for it
    postPackage: async (_config, { platform, outputPaths }) => {
      // Packaging changes the app after Electron signed it, and macOS calls a downloaded app with a broken signature
      // damaged; a plain signature of its own lets the user open it from the privacy settings
      if (platform === 'darwin' && process.platform === 'darwin')
        for (const dir of outputPaths)
          execFileSync('codesign', ['--force', '--deep', '--sign', '-', path.join(dir, 'crew.app')], { stdio: 'pipe' });
      if (platform !== 'win32') return;
      for (const dir of outputPaths) {
        const build = path.dirname(dir);
        for (const name of await fs.readdir(build))
          if (path.join(build, name) !== dir) await fs.rm(path.join(build, name), { recursive: true, force: true });
        for (const name of await fs.readdir(dir)) await fs.rename(path.join(dir, name), path.join(build, name));
        await fs.rmdir(dir);
      }
    },
  },
  // The macOS app as a zip, which any computer can make, and as a .pkg installer, which only a Mac can make
  makers: [new MakerZIP({}, ['darwin']), new MakerPKG({}, ['darwin'])],
  plugins: [
    new VitePlugin({
      build: [
        { entry: 'src/backend/index.ts', config: 'vite.main.config.mts', target: 'main' },
        { entry: 'src/preload.ts', config: 'vite.preload.config.mts', target: 'preload' },
      ],
      renderer: [{ name: 'main_window', config: 'vite.renderer.config.mts' }],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
