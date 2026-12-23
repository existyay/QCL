import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzePack,
  detectLoaderFromVersion,
  detectPackFormat,
  parseCurseForgeManifest,
  parseModrinthIndex,
  parsePackJson,
  recommendedProfile,
  scanModsDir,
} from '@qcl/pack';

const cfManifest = {
  minecraft: { version: '1.20.1', modLoaders: [{ id: 'forge-47.2.0', primary: true }, { id: 'fabric-0.15.0' }] },
  manifestType: 'minecraftModpack',
  manifestVersion: 1,
  name: 'QCL Mega Pack',
  version: '1.0.0',
  author: 'QCL',
  files: Array.from({ length: 150 }, (_, i) => ({ projectID: 1000 + i, fileID: 2000 + i, required: i < 140 })),
  overrides: 'overrides',
};

const modrinthIndex = {
  formatVersion: 1,
  game: 'minecraft',
  versionId: '2.3.1',
  name: 'QCL Fabric Pack',
  dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.5' },
  files: [
    { path: 'mods/a.jar', hashes: { sha1: 'aa', sha512: 'bb' }, env: { client: 'required', server: 'required' }, downloads: ['https://cdn.modrinth.com/a.jar'], fileSize: 1000 },
    { path: 'mods/b.jar', hashes: { sha1: 'cc' }, env: { client: 'optional', server: 'required' }, downloads: ['https://cdn.modrinth.com/b.jar'], fileSize: 2000 },
    { path: 'mods/server-only.jar', hashes: { sha1: 'dd' }, env: { client: 'unsupported', server: 'required' }, downloads: ['https://cdn.modrinth.com/c.jar'], fileSize: 500 },
  ],
};

test('detectLoaderFromVersion：按库依赖、mainClass、id 识别加载器', () => {
  const fabric = detectLoaderFromVersion({ libraries: [{ name: 'net.fabricmc:fabric-loader:0.16.5' }] });
  assert.equal(fabric.loader, 'fabric');
  assert.equal(fabric.loaderVersion, '0.16.5');

  const quilt = detectLoaderFromVersion({ libraries: [{ name: 'org.quiltmc:quilt-loader:0.26.0' }] });
  assert.equal(quilt.loader, 'quilt');

  const neo = detectLoaderFromVersion({ libraries: [{ name: 'net.neoforged:neoforge:21.1.72' }] });
  assert.equal(neo.loader, 'neoforge');
  assert.equal(neo.loaderVersion, '21.1.72');

  const forge = detectLoaderFromVersion({ mainClass: 'net.minecraftforge.bootstrap.BootstrapLauncher' });
  assert.equal(forge.loader, 'forge');
  const legacyForge = detectLoaderFromVersion({ mainClass: 'net.minecraft.launchwrapper.Launch' });
  assert.equal(legacyForge.loader, 'forge');
  const idOnly = detectLoaderFromVersion({ id: '1.20.1-forge-47.2.0' });
  assert.equal(idOnly.loader, 'forge');
  const vanilla = detectLoaderFromVersion({ id: '1.21.1', mainClass: 'net.minecraft.client.main.Main' });
  assert.equal(vanilla.loader, 'vanilla');
});

test('scanModsDir：统计 jar、禁用文件与体积最大的 mod', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-mods-scan-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'small.jar'), Buffer.alloc(10));
  fs.writeFileSync(path.join(dir, 'big.jar'), Buffer.alloc(500));
  fs.writeFileSync(path.join(dir, 'medium.jar'), Buffer.alloc(100));
  fs.writeFileSync(path.join(dir, 'off.jar.disabled'), Buffer.alloc(20));
  fs.writeFileSync(path.join(dir, 'readme.txt'), 'x');
  fs.mkdirSync(path.join(dir, 'folder'));

  const scan = scanModsDir(dir);
  assert.equal(scan.jarCount, 3);
  assert.equal(scan.disabledCount, 1);
  assert.equal(scan.totalBytes, 610);
  assert.deepEqual(scan.largest.map((l) => l.name), ['big.jar', 'medium.jar', 'small.jar']);

  const missing = scanModsDir(path.join(dir, 'nope'));
  assert.equal(missing.jarCount, 0);
  assert.equal(missing.totalBytes, 0);
});

test('CurseForge manifest：解析主加载器、文件数与 overrides 目录', () => {
  const parsed = parseCurseForgeManifest(cfManifest);
  assert.equal(parsed.format, 'curseforge');
  assert.equal(parsed.name, 'QCL Mega Pack');
  assert.equal(parsed.minecraftVersion, '1.20.1');
  assert.equal(parsed.loader, 'forge');
  assert.equal(parsed.loaderVersion, '47.2.0');
  assert.equal(parsed.fileCount, 150);
  assert.equal(parsed.requiredFileCount, 140);
  assert.equal(parsed.optionalFileCount, 10);
  assert.equal(parsed.overridesDir, 'overrides');
  assert.throws(() => parseCurseForgeManifest({}), /manifest\.json/);
});

test('Modrinth index：loader 版本、客户端文件过滤与下载体积', () => {
  const parsed = parseModrinthIndex(modrinthIndex);
  assert.equal(parsed.format, 'modrinth');
  assert.equal(parsed.name, 'QCL Fabric Pack');
  assert.equal(parsed.minecraftVersion, '1.21.1');
  assert.equal(parsed.loader, 'fabric');
  assert.equal(parsed.loaderVersion, '0.16.5');
  assert.equal(parsed.fileCount, 3);
  assert.equal(parsed.requiredFileCount, 2, 'server-only 文件客户端不需要');
  assert.equal(parsed.clientFileCount, 2);
  assert.equal(parsed.optionalFileCount, 1);
  assert.equal(parsed.totalDownloadBytes, 3500);
  assert.throws(() => parseModrinthIndex({ files: [] }), /dependencies/);

  const neo = parseModrinthIndex({ ...modrinthIndex, dependencies: { minecraft: '1.21.1', neoforge: '21.1.72' } });
  assert.equal(neo.loader, 'neoforge');
  assert.equal(neo.loaderVersion, '21.1.72');
  const forgePack = parseModrinthIndex({ ...modrinthIndex, dependencies: { minecraft: '1.20.1', forge: '47.2.0' } });
  assert.equal(forgePack.loader, 'forge');
  const vanillaPack = parseModrinthIndex({ ...modrinthIndex, dependencies: { minecraft: '1.21.1' } });
  assert.equal(vanillaPack.loader, 'vanilla');
});

test('detectPackFormat / parsePackJson 区分两种整合包并拒绝未知格式', () => {
  assert.equal(detectPackFormat(cfManifest), 'curseforge');
  assert.equal(detectPackFormat(modrinthIndex), 'modrinth');
  assert.equal(detectPackFormat({}), undefined);
  assert.equal(parsePackJson(modrinthIndex).format, 'modrinth');
  assert.throws(() => parsePackJson({ hello: 1 }), /无法识别/);
});

test('analyzePack：按文件数与本地 mods 数量推荐整合包等级和激进档案', () => {
  const analysis = analyzePack(cfManifest, 0);
  assert.equal(analysis.packClass, 'insane');
  assert.equal(analysis.fileCount, 150);
  assert.equal(analysis.recommended.allocation, 'aggressive');
  assert.equal(analysis.recommended.gc, 'auto');
  assert.equal(analysis.recommended.packProfile, 'insane');
  assert.equal(analysis.recommended.loader, 'forge');

  const withLocalMods = analyzePack(modrinthIndex, 400);
  assert.equal(withLocalMods.packClass, 'mega');
  assert.equal(withLocalMods.recommended.modCount, 400);

  const small = recommendedProfile(8, 'fabric');
  assert.equal(small.packProfile, 'light');
  assert.equal(small.pretouch, true);
  assert.equal(small.cds?.mode, 'auto');
  const vanilla = recommendedProfile(0, 'vanilla');
  assert.equal(vanilla.packProfile, 'vanilla');
});
