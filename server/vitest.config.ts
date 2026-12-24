import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 15000,
    setupFiles: ['./tests/env.setup.ts'],
    // Tests hit a real MySQL instance and share tenant state across files,
    // so they run one at a time rather than in parallel workers.
    fileParallelism: false,
  },
});
