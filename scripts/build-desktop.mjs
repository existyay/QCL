import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktopDir = path.join(rootDir, 'apps', 'desktop');
const repoRoot = rootDir;

const alias = {
  '@qcl/core': path.join(repoRoot, 'packages/core/src/index.ts'),
  '@qcl/tuning': path.join(repoRoot, 'packages/tuning/src/index.ts'),
  '@qcl/pack': path.join(repoRoot, 'packages/pack/src/index.ts'),
  '@qcl/service': path.join(repoRoot, 'packages/service/src/index.ts'),
};

console.log('[build-desktop] building renderer…');
await viteBuild({ configFile: path.join(desktopDir, 'vite.config.ts') });

console.log('[build-desktop] bundling main + preload…');
await esbuild({
  entryPoints: {
    main: path.join(desktopDir, 'src', 'main.ts'),
    preload: path.join(desktopDir, 'src', 'preload.ts'),
  },
  outdir: path.join(desktopDir, 'dist'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  sourcemap: true,
  alias,
  logLevel: 'info',
  outExtension: { '.js': '.cjs' },
});

console.log('[build-desktop] done.');
