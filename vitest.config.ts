import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests share one Postgres with compiled Worker process tests; 5s is too tight under that load.
    testTimeout: 15_000,
  },
});
