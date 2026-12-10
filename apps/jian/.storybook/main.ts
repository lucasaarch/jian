import type { StorybookConfig } from '@storybook/react-vite';
import tailwindcss from '@tailwindcss/vite';
import { mergeConfig } from 'vite';

const syncPort = Number(process.env.WEBSTORM_ADDON_STORYBOOK_SYNC_PORT);

const config: StorybookConfig = {
  framework: '@storybook/react-vite',
  stories: ['../src/renderer/**/*.stories.@(ts|tsx)'],
  addons: [
    '@storybook/addon-docs',
    '@storybook/addon-a11y',
    '@storybook/addon-vitest',
    ...(Number.isInteger(syncPort) && syncPort > 0 && syncPort <= 65535
      ? [{ name: 'addon-storybook-sync', options: { port: syncPort } }]
      : []),
  ],
  core: { disableTelemetry: true },
  viteFinal: (config) => mergeConfig(config, { plugins: [tailwindcss()] }),
};

export default config;
