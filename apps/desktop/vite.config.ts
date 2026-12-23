import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(rootDir, '../..');

export default defineConfig({
  root: path.join(rootDir, 'renderer'),
  base: './',
  plugins: [svelte({ configFile: path.join(rootDir, 'svelte.config.js') })],
  resolve: {
    alias: {
      '@qcl/core': path.join(repoRoot, 'packages/core/src/index.ts'),
      '@qcl/tuning': path.join(repoRoot, 'packages/tuning/src/index.ts'),
      '@qcl/pack': path.join(repoRoot, 'packages/pack/src/index.ts'),
      '@qcl/market': path.join(repoRoot, 'packages/market/src/index.ts'),
      '@qcl/service': path.join(repoRoot, 'packages/service/src/index.ts'),
    },
  },
  build: {
    outDir: path.join(rootDir, 'dist/renderer'),
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: false,
  },
});
