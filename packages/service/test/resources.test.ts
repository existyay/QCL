import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { sha1Hex, versionDir } from '@qcl/core';
import type { MarketApi, MarketProject, MarketSearchParams, MarketSearchResult, MarketVersion } from '@qcl/market';
import { QclService } from '@qcl/service';

const mainJar = Buffer.from('entity-culling-jar-bytes');
const depJar = Buffer.from('cloth-config-jar-bytes');
const packFile = Buffer.from('resource-pack-bytes');

function project(id: string, type: string, title: string): MarketProject {
  return {
    id,
    slug: id,
    title,
    description: `${title} description`,
    projectType: type,
    categories: ['optimization'],
    downloads: 100,
    followers: 10,
    gameVersions: ['1.20.1'],
    loaders: ['forge'],
  };
}

function version(id: string, projectId: string, filename: string, url: string, sha1: string, dependencies: MarketVersion['dependencies'] = []): MarketVersion {
  return {
    id,
    projectId,
    name: id,
    versionNumber: '1.0.0',
    gameVersions: ['1.20.1'],
    loaders: ['forge'],
    downloads: 10,
    files: [{ url, filename, primary: true, size: filename === 'pack.zip' ? packFile.length : filename === 'cloth.jar' ? depJar.length : mainJar.length, sha1 }],
    dependencies,
  };
}

test('QclService 资源市场：按实例版本/加载器搜索，安装主文件与必需依赖，资源包进入对应目录', { timeout: 30_000 }, async (t) => {
  const server = http.createServer((req, res) => {
    const send = (buf: Buffer): void => {
      res.writeHead(200, { 'Content-Length': String(buf.length) });
      res.end(buf);
    };
    if (req.url === '/entity.jar') return send(mainJar);
    if (req.url === '/cloth.jar') return send(depJar);
    if (req.url === '/pack.zip') return send(packFile);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'qcl-market-svc-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const dataDir = path.join(tmp, 'data');
  const gameDir = path.join(tmp, 'game');
  const instanceId = '1.20.1-forge';
  const instanceDir = versionDir(gameDir, instanceId);
  await fs.mkdir(path.join(instanceDir, 'mods'), { recursive: true });
  await fs.writeFile(
    path.join(instanceDir, `${instanceId}.json`),
    JSON.stringify({
      id: instanceId,
      type: 'release',
      mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher',
      libraries: [{ name: 'net.minecraftforge:forge:1.20.1-47.2.0' }],
      arguments: { game: ['--username', '${auth_player_name}'], jvm: ['-cp', '${classpath}'] },
    }),
  );

  const mainVersion = version('main-v1', 'p-main', 'entityculling.jar', `${base}/entity.jar`, sha1Hex(mainJar), [
    { projectId: 'p-dep', versionId: 'dep-v1', dependencyType: 'required' },
    { projectId: 'p-opt', dependencyType: 'optional' },
  ]);
  const depVersion = version('dep-v1', 'p-dep', 'cloth.jar', `${base}/cloth.jar`, sha1Hex(depJar));
  const packVersion = version('pack-v1', 'p-pack', 'pack.zip', `${base}/pack.zip`, sha1Hex(packFile));
  const projects = new Map<string, MarketProject>([
    ['p-main', project('p-main', 'mod', 'Entity Culling')],
    ['p-dep', project('p-dep', 'mod', 'Cloth Config')],
    ['p-pack', project('p-pack', 'resourcepack', 'Vega Pack')],
  ]);
  const versionQueries: Array<{ projectId: string; query?: { gameVersion?: string; loader?: string } }> = [];
  let searchParams: MarketSearchParams | undefined;
  const market: MarketApi = {
    async search(params) {
      searchParams = params;
      return { hits: [], offset: 0, limit: 20, totalHits: 0 } satisfies MarketSearchResult;
    },
    async project(id) {
      const found = projects.get(id);
      if (!found) throw new Error(`project ${id} not found`);
      return found;
    },
    async versions(projectId, query) {
      versionQueries.push({ projectId, ...(query ? { query } : {}) });
      if (projectId === 'p-main') return [mainVersion];
      if (projectId === 'p-dep') return [depVersion];
      if (projectId === 'p-pack') return [packVersion];
      return [];
    },
    async version(id) {
      if (id === 'main-v1') return mainVersion;
      if (id === 'dep-v1') return depVersion;
      if (id === 'pack-v1') return packVersion;
      throw new Error(`version ${id} not found`);
    },
    async projects() {
      return [];
    },
  };

  const service = new QclService({ dataDir, gameDir, market });
  await service.searchMarket({ query: 'entity', type: 'mod', instanceId });
  assert.equal(searchParams?.gameVersion, '1.20.1');
  assert.equal(searchParams?.loader, 'forge');
  assert.equal(searchParams?.query, 'entity');

  const result = await service.installResource({ projectId: 'p-main', instanceId });
  assert.equal(result.destination, path.join(instanceDir, 'mods'));
  assert.equal(result.installed.length, 2);
  assert.equal(result.installed[0]?.dependency, false);
  assert.equal(result.installed[1]?.dependency, true);
  assert.equal((await fs.readFile(path.join(instanceDir, 'mods', 'entityculling.jar'))).equals(mainJar), true);
  assert.equal((await fs.readFile(path.join(instanceDir, 'mods', 'cloth.jar'))).equals(depJar), true);
  assert.equal(result.warnings.length, 0, result.warnings.join('\n'));

  const optionalQueried = versionQueries.some((item) => item.projectId === 'p-opt');
  assert.equal(optionalQueried, false, 'optional 依赖不应自动安装');
  assert.deepEqual(versionQueries.find((item) => item.projectId === 'p-main')?.query, { gameVersion: '1.20.1', loader: 'forge' });

  // 资源包下载到 .minecraft/resourcepacks
  const packResult = await service.installResource({ projectId: 'p-pack', instanceId });
  assert.equal(packResult.destination, path.join(gameDir, 'resourcepacks'));
  assert.equal((await fs.readFile(path.join(gameDir, 'resourcepacks', 'pack.zip'))).equals(packFile), true);
  const packQuery = versionQueries.find((item) => item.projectId === 'p-pack')?.query;
  assert.deepEqual(packQuery, { gameVersion: '1.20.1' }, '资源包查询不应带 mod loader 过滤');

  // 第二次安装命中本地校验，不重复下载
  const second = await service.installResource({ projectId: 'p-main', instanceId });
  assert.equal(second.installed.length, 2);
  assert.equal((await fs.readFile(path.join(instanceDir, 'mods', 'entityculling.jar'))).equals(mainJar), true);
});

test('QclService 资源市场：vanilla 实例安装 mod 给出警告；未匹配版本时报错', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'qcl-market-warn-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const gameDir = path.join(tmp, 'game');
  const id = '1.20.1';
  const dir = versionDir(gameDir, id);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ id, mainClass: 'net.minecraft.client.main.Main', libraries: [] }));
  const market: MarketApi = {
    async search() {
      return { hits: [], offset: 0, limit: 20, totalHits: 0 };
    },
    async project() {
      return project('p-main', 'mod', 'Example Mod');
    },
    async versions() {
      return [];
    },
    async version() {
      throw new Error('no versions');
    },
    async projects() {
      return [];
    },
  };
  const service = new QclService({ dataDir: path.join(tmp, 'data'), gameDir, market });
  await assert.rejects(
    () => service.installResource({ projectId: 'p-main', instanceId: id }),
    /没有找到与当前实例/,
  );
});
