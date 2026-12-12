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
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: 'chromium' }],
    },
  },
});
