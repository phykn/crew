// What Vite builds, for Electron Forge's packages and for the window tests' quick build alike
/** @type {import('@electron-forge/plugin-vite').VitePluginConfig} */
export const VITE = {
  build: [
    { entry: 'src/backend/index.ts', config: 'vite.main.config.mts', target: 'main' },
    { entry: 'src/preload.ts', config: 'vite.preload.config.mts', target: 'preload' },
  ],
  renderer: [{ name: 'main_window', config: 'vite.renderer.config.mts' }],
};
