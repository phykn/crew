import fs from 'node:fs';
import { isBuiltin } from 'node:module';
import { defineConfig, type Plugin } from 'vite';

const SDK = '@anthropic-ai/claude-agent-sdk';
const CARRIED = './claude-sdk.mjs';

// A package holds what Vite builds and no node_modules, so the Claude SDK goes in beside the code as Anthropic made it,
// and an import a package could not answer stops the build instead of the user's first message
const carried: Plugin = {
  name: 'carried',
  generateBundle(_options, bundle) {
    this.emitFile({
      type: 'asset',
      fileName: CARRIED.slice(2),
      source: fs.readFileSync(`node_modules/${SDK}/sdk.mjs`),
    });
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== 'chunk') continue;
      for (const id of [...chunk.imports, ...chunk.dynamicImports])
        if (!isBuiltin(id) && !/^electron($|\/)/.test(id) && !bundle[id] && id !== SDK && id !== CARRIED)
          this.error(`${chunk.fileName} would look for ${id} in node_modules, which a package does not have`);
    }
  },
};

export default defineConfig({
  plugins: [carried],
  build: { rolldownOptions: { external: [SDK], output: { paths: { [SDK]: CARRIED } } } },
});
