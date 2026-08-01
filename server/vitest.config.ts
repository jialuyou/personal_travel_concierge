import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // The integration suites share one database and each resets it between
    // tests, so running files concurrently deadlocks on the truncate. The
    // whole suite runs in a couple of seconds, which makes sequential files a
    // cheaper answer than giving each file its own schema.
    fileParallelism: false,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/db/migrate.ts', 'src/main.ts'],
    },
  },
});
