import { join } from 'node:path';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  optimizeDeps: {
    include: ['@base-ui/react/combobox', '@base-ui/react/popover', '@jian/ui > sonner'],
  },
  plugins: [
    storybookTest({
      configDir: join(import.meta.dirname, '.storybook'),
      storybookUrl: 'http://127.0.0.1:6006',
      storybookScript: 'pnpm storybook --ci',
    }),
  ],
  test: {
    setupFiles: [join(import.meta.dirname, '.storybook/isolate-storage.ts')],
    // The full live-voice flow includes recording across several deliberate UI transitions.
    testTimeout: 35_000,
    browser: {
      enabled: true,
      // Storybook dispatches synthetic clicks that do not grant Chromium media activation.
      provider: playwright({
        launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
      }),
      headless: true,
      instances: [{ browser: 'chromium' }],
    },
  },
});
