import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    // Vite resolves package imports before tsconfig paths. Use source for tests.
    alias: {
      '#gateway': fileURLToPath(new URL('./src', import.meta.url)),
      '@bench': fileURLToPath(new URL('./bench', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    clearMocks: true,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/main.ts', 'src/config.ts'],
      reporter: ['text', 'html'],
    },
  },
});
