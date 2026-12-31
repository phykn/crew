import { defineConfig } from 'vitest/config';

// Unit tests use a fake SDK and run in seconds; live tests call real Claude and cost money, so they are there only when
// asked for by name, and a bare `vitest run` never starts them
const live = process.argv.some((arg) => /^(--project=)?live$/.test(arg));

export default defineConfig({
  test: {
    projects: [
      // A busy Windows runner takes seconds over what is a tenth of one elsewhere
      { test: { name: 'unit', include: ['tests/**/*.test.ts'], exclude: ['tests/live/**'], testTimeout: 20_000 } },
      ...(live ? [{ test: { name: 'live', include: ['tests/live/*.test.ts'], testTimeout: 300_000 } }] : []),
    ],
  },
});
