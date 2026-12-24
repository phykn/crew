import { defineConfig } from '@playwright/test';

// Measures, not a test: it lives apart from e2e, runs only when asked, and one window at a time so none slows another
export default defineConfig({ testDir: '.', globalSetup: '../e2e/launch.ts', workers: 1, timeout: 120_000 });
