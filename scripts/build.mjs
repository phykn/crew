// Builds the code as a package holds it, without making the package: the window tests run Electron on this folder, and
// macOS looks over a newly made app for a minute before it lets anything start
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { VITE } from './vite.mjs';

const root = path.join(import.meta.dirname, '..');
// Forge's own reading of the configs, so both builds are the same; the plugin does not export it
const generator = path.join(root, 'node_modules/@electron-forge/plugin-vite/dist/ViteConfig.js');
const { default: ViteConfigGenerator } = await import(pathToFileURL(generator).href);
const forge = new ViteConfigGenerator(VITE, root, true);
const configs = await Promise.all([
  ...VITE.build.map((spec) => forge.resolveConfig(spec, spec.target)),
  ...VITE.renderer.map((spec) => forge.resolveConfig(spec, 'renderer')),
]);
await Promise.all(configs.map((config) => build({ configFile: false, logLevel: 'error', ...config })));
