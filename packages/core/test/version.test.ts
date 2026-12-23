import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadVersion, mergeVersionJson, versionDir, clientJarPath, LauncherError, type VersionJson } from '@qcl/core';

const parent: VersionJson = {
  id: '1.20.1',
  mainClass: 'net.minecraft.client.main.Main',
  type: 'release',
  javaVersion: { component: 'java-runtime-gamma', majorVersion: 17 },
  libraries: [
    { name: 'com.mojang:brigadier:1.2.9' },
    { name: 'org.ow2.asm:asm:9.5' },
  ],
  arguments: {
    game: ['--username', '${auth_player_name}', '--version', '${version_name}'],
    jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'],
  },
  downloads: { client: { url: 'https://example.invalid/client.jar', sha1: 'abc', size: 10 } },
  assetIndex: { id: '5', sha1: 'idx', size: 100 },
};

const child: VersionJson = {
  id: '1.20.1-fabric',
  inheritsFrom: '1.20.1',
  mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
  libraries: [
    { name: 'net.fabricmc:fabric-loader:0.15.11', url: 'https://maven.fabricmc.net/' },
    { name: 'org.ow2.asm:asm:9.6' },
  ],
  arguments: {
    jvm: ['-DFabricMcEmu=net.minecraft.client.main.Main'],
    game: ['--fabric-extra'],
  },
  javaVersion: { component: 'java-runtime-gamma', majorVersion: 21 },
};

test('mergeVersionJson：子版本优先并合并库与参数', () => {
  const merged = mergeVersionJson(parent, child);
  assert.equal(merged.id, '1.20.1-fabric');
  assert.equal(merged.mainClass, 'net.fabricmc.loader.impl.launch.knot.KnotClient');
  assert.equal(merged.javaVersion?.majorVersion, 21);
  assert.equal(merged.assetIndex?.id, '5');
  // 库顺序：子库在前；同 group:artifact 去重被子版本覆盖
  assert.deepEqual(
    merged.libraries?.map((l) => l.name),
    ['net.fabricmc:fabric-loader:0.15.11', 'org.ow2.asm:asm:9.6', 'com.mojang:brigadier:1.2.9'],
  );
  // 参数按子在前、父在后拼接
  assert.deepEqual(merged.arguments?.jvm, ['-DFabricMcEmu=net.minecraft.client.main.Main', '-Djava.library.path=${natives_directory}', '-cp', '${classpath}']);
  assert.deepEqual(merged.arguments?.game, ['--fabric-extra', '--username', '${auth_player_name}', '--version', '${version_name}']);
  // 父版本 client 下载定义保留
  assert.equal(merged.downloads?.client?.sha1, 'abc');
});

test('mergeVersionJson：legacy minecraftArguments 与 arguments 互不覆盖', () => {
  const legacyParent: VersionJson = {
    id: '1.12.2',
    mainClass: 'net.minecraft.client.main.Main',
    minecraftArguments: '--username ${auth_player_name} --version ${version_name}',
    libraries: [],
  };
  const forgeChild: VersionJson = {
    id: '1.12.2-forge',
    inheritsFrom: '1.12.2',
    mainClass: 'net.minecraft.launchwrapper.Launch',
    libraries: [{ name: 'net.minecraftforge:forge:1.12.2-14.23.5.2860' }],
  };
  const merged = mergeVersionJson(legacyParent, forgeChild);
  assert.equal(merged.minecraftArguments, '--username ${auth_player_name} --version ${version_name}');
  assert.equal(merged.arguments, undefined);
  assert.equal(merged.javaVersion, undefined);
});

async function withTmp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vega-version-test-'));
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function writeVersion(dir: string, id: string, json: unknown): Promise<void> {
  const d = versionDir(dir, id);
  await fs.mkdir(d, { recursive: true });
  await fs.writeFile(path.join(d, `${id}.json`), JSON.stringify(json), 'utf8');
}

test('loadVersion：继承链合并并确定 client jar 归属', async () => {
  await withTmp(async (dir) => {
    await writeVersion(dir, '1.20.1', parent);
    await writeVersion(dir, 'fabric', { ...child });
    await writeVersion(dir, 'custom', {
      id: 'custom',
      inheritsFrom: '1.20.1',
      mainClass: 'custom.Main',
      downloads: { client: { url: 'https://example.invalid/custom.jar', sha1: 'def' } },
      libraries: [],
    });

    const loaded = await loadVersion(dir, 'fabric');
    assert.deepEqual(loaded.chain, ['fabric', '1.20.1']);
    assert.equal(loaded.rootId, '1.20.1');
    // 顶层 JSON 自带的 id 保留（目录名与 JSON id 不同也允许）
    assert.equal(loaded.version.id, '1.20.1-fabric');
    // fabric 自己没有 client 下载：沿用父版本 1.20.1 的 jar
    assert.equal(loaded.version.resolvedJarVersion, '1.20.1');
    assert.equal(clientJarPath(dir, loaded.version.resolvedJarVersion!), path.join(dir, 'versions', '1.20.1', '1.20.1.jar'));

    const custom = await loadVersion(dir, 'custom');
    // 子版本自带 downloads.client：jar 归属自定义版本目录
    assert.equal(custom.version.resolvedJarVersion, 'custom');

    // jar 字段显式指定父版本
    await writeVersion(dir, 'explicit-jar', { id: 'explicit-jar', inheritsFrom: '1.20.1', jar: '1.20.1', mainClass: 'x.Y', libraries: [] });
    const explicit = await loadVersion(dir, 'explicit-jar');
    assert.equal(explicit.version.resolvedJarVersion, '1.20.1');
  });
});

test('loadVersion：循环继承与缺失版本给出明确错误码', async () => {
  await withTmp(async (dir) => {
    await writeVersion(dir, 'a', { id: 'a', inheritsFrom: 'b', mainClass: 'x', libraries: [] });
    await writeVersion(dir, 'b', { id: 'b', inheritsFrom: 'a', mainClass: 'x', libraries: [] });
    await assert.rejects(
      () => loadVersion(dir, 'a'),
      (err: unknown) => err instanceof LauncherError && err.code === 'VERSION_CYCLE',
    );
    await assert.rejects(
      () => loadVersion(dir, 'does-not-exist'),
      (err: unknown) => err instanceof LauncherError && err.code === 'VERSION_MISSING',
    );
    await writeVersion(dir, 'orphan', { id: 'orphan', inheritsFrom: 'missing-parent', mainClass: 'x', libraries: [] });
    await assert.rejects(
      () => loadVersion(dir, 'orphan'),
      (err: unknown) => err instanceof LauncherError && err.code === 'VERSION_PARENT_MISSING',
    );
  });
});

test('loadVersion：rawJson 可直接提供顶层 JSON，同时仍从磁盘解析父版本', async () => {
  await withTmp(async (dir) => {
    await writeVersion(dir, '1.20.1', parent);
    const loaded = await loadVersion(dir, 'raw-child', {
      rawJson: JSON.stringify({ id: 'raw-child', inheritsFrom: '1.20.1', mainClass: 'raw.Main', libraries: [] }),
    });
    assert.equal(loaded.version.mainClass, 'raw.Main');
    assert.equal(loaded.chain.length, 2);
  });
});
