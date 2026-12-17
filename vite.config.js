import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function localHttps(command, mode) {
  if (command !== 'serve' || mode !== 'aws') return {};
  const certFile = resolve('.local-certs/dev-cert.pem');
  const keyFile = resolve('.local-certs/dev-key.pem');
  if (!existsSync(certFile) || !existsSync(keyFile)) {
    throw new Error('Local HTTPS certificate missing. Run `npm run setup:dev-https` first.');
  }
  return { https: { cert: readFileSync(certFile), key: readFileSync(keyFile) } };
}

export default defineConfig(({ mode, command }) => ({
  plugins: [react(), ...(mode === 'github-pages' ? [{
    name: 'github-pages-history-fallback',
    writeBundle() {
      const outputDirectory = resolve('dist-pages');
      copyFileSync(resolve(outputDirectory, 'index.html'), resolve(outputDirectory, '404.html'));
    },
  }] : [])],
  ...(mode === 'github-pages' ? {
    base: '/food-inventory/',
    publicDir: 'public-pages',
    build: { outDir: 'dist-pages' },
  } : mode === 'aws' ? {
    publicDir: 'public-aws',
  } : mode === 'ios' ? {
    publicDir: 'public-ios',
    build: { outDir: 'dist-mobile' },
  } : mode === 'android' ? {
    publicDir: 'public-android',
    build: { outDir: 'dist-mobile' },
  } : {}),
  server: {
    ...localHttps(command, mode),
    proxy: { '/api': { target: 'http://127.0.0.1:4179', xfwd: true } },
  },
}));
