import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Scripts that are run by hand are checked by running them.
      exclude: ['src/**/*.test.ts', 'src/embed-all.ts', 'src/llm-check.ts', 'src/index.ts'],
      // Not 100: a branch nobody can reach is not worth a test.
      thresholds: { lines: 70 },
    },
  },
});
