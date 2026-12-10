import { createRequire } from 'node:module';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const require = createRequire(import.meta.url);
const rendererPort = Number(process.env.JIAN_RENDERER_PORT ?? 5175);

if (!Number.isInteger(rendererPort) || rendererPort < 1 || rendererPort > 65535) {
  throw new Error('JIAN_RENDERER_PORT must be a TCP port number between 1 and 65535.');
}

export default defineConfig(({ command }) => {
  if (command === 'serve' && !process.env.ELECTRON_EXEC_PATH) {
    // Electron's entry point installs a missing binary. electron-vite only looks up its path.
    process.env.ELECTRON_EXEC_PATH = require('electron');
  }

  return {
    main: { build: { externalizeDeps: false } },
    preload: {
      build: {
        externalizeDeps: false,
        rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
      },
    },
    renderer: {
      plugins: [
        react(),
        tailwindcss(),
        {
          name: 'jian-development-csp',
          transformIndexHtml(html) {
            if (command !== 'serve') return html;
            // Vite injects React Refresh and styles in development.
            return html
              .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
              .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
              .replace("connect-src 'self'", `connect-src 'self' ws://127.0.0.1:${rendererPort}`);
          },
        },
      ],
      server: {
        host: '127.0.0.1',
        port: rendererPort,
        strictPort: true,
        hmr: { protocol: 'ws', host: '127.0.0.1', clientPort: rendererPort },
      },
    },
  };
});
