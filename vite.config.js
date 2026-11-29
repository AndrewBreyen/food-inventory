import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  ...(mode === 'github-pages' ? {
    base: '/food-inventory/',
    publicDir: 'public-pages',
    build: { outDir: 'dist-pages' },
  } : mode === 'ios' ? {
    publicDir: 'public-ios',
    build: { outDir: 'dist-ios' },
  } : {}),
  server: {
    proxy: { '/api': { target: 'http://127.0.0.1:4179', xfwd: true } },
  },
}));
