import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  resolve: {
    alias: {
      '@artax/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    allowedHosts: true,
    proxy: {
      '/api': {
        target: process.env.VITE_API_URL || 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  // Карты исходников в прод-сборку не кладём: фронт выложен в открытый
  // доступ, и вместе с картами туда уехал бы читаемый код админки.
  // Режим demo — статическая витрина для GitHub Pages: собираем preview.html
  // (ответы сервера подставлены демо-данными), пути относительные.
  base: mode === 'demo' ? './' : '/',
  build:
    mode === 'demo'
      ? {
          outDir: 'dist-demo',
          sourcemap: false,
          rollupOptions: { input: fileURLToPath(new URL('preview.html', import.meta.url)) },
        }
      : { outDir: 'dist', sourcemap: mode !== 'production' },
}));
