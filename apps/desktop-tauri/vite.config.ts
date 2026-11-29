import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const isTauri = mode === 'tauri';

  return {
    base: isTauri ? './' : '/',
    plugins: [react(), tailwindcss()],
    clearScreen: false,
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
    },
    build: {
      outDir: isTauri ? 'dist/tauri' : 'dist/web',
    },
  };
});
