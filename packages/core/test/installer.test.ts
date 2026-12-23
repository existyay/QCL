import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { installVersion, sha1Hex, defaultRuleContext } from '@qcl/core';

test('installVersion：从 manifest 完整安装版本、库、natives jar、日志配置与资源（本地 HTTP 服务器）', async (t) => {
  const clientJar = Buffer.from('fake client jar bytes');
  const libJar = Buffer.from('fake library bytes');
  const nativeJarPath = await fs.mkdtemp(path.join(os.tmpdir(), 'vega-native-src-'));
  t.after(() => fs.rm(nativeJarPath, { recursive: true, force: true }));
  const nativeZipFile = path.join(nativeJarPath, 'natives.jar');
  {
    const zip = new AdmZip();
    zip.addFile('demo.dll', Buffer.from('dll'));
    zip.addFile('META-INF/MANIFEST.MF', Buffer.from('m'));
    zip.writeZip(nativeZipFile);
  }
  const nativeJar = await fs.readFile(nativeZipFile);
  const logConfig = Buffer.from('<Configuration/>');
  const assetA = Buffer.from('sound-a');
  const assetB = Buffer.from('lang-b');
  const hashes = {
    client: sha1Hex(clientJar),
    lib: sha1Hex(libJar),
    native: sha1Hex(nativeJar),
    log: sha1Hex(logConfig),
    assetA: sha1Hex(assetA),
    assetB: sha1Hex(assetB),
  };
  let indexBuffer = Buffer.alloc(0);
  let versionBuffer = Buffer.alloc(0);
  let manifestBuffer = Buffer.alloc(0);
  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    const send = (buf: Buffer, status = 200): void => {
      res.writeHead(status, { 'Content-Length': String(buf.length) });
      res.end(buf);
    };
    switch (url) {
      case '/manifest.json':
        send(manifestBuffer);
        return;
      case '/1.0.json':
        send(versionBuffer);
        return;
      case '/client.jar':
        send(clientJar);
        return;
      case '/libs/demo-1.0.jar':
        send(libJar);
        return;
      case '/native.jar':
        send(nativeJar);
        return;
      case '/log/client.xml':
        send(logConfig);
        return;
      case '/assets/indexes/1.json':
        send(indexBuffer);
        return;
      case `/assets/${hashes.assetA.slice(0, 2)}/${hashes.assetA}`:
        send(assetA);
        return;
      case `/assets/${hashes.assetB.slice(0, 2)}/${hashes.assetB}`:
        send(assetB);
        return;
      default:
        send(Buffer.from('not found'), 404);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  indexBuffer = Buffer.from(
    JSON.stringify({
      objects: {
        'sounds/a.ogg': { hash: hashes.assetA, size: assetA.length },
        'minecraft/lang/b.json': { hash: hashes.assetB, size: assetB.length },
      },
    }),
  );
  versionBuffer = Buffer.from(
    JSON.stringify({
      id: '1.0',
      type: 'release',
      mainClass: 'demo.Main',
      javaVersion: { majorVersion: 21 },
      assetIndex: { id: '1', url: `${base}/assets/indexes/1.json`, sha1: sha1Hex(indexBuffer), size: indexBuffer.length },
      downloads: { client: { url: `${base}/client.jar`, sha1: hashes.client, size: clientJar.length } },
      libraries: [
        {
          name: 'com.example:demo:1.0',
          downloads: { artifact: { path: 'com/example/demo/1.0/demo-1.0.jar', url: `${base}/libs/demo-1.0.jar`, sha1: hashes.lib, size: libJar.length } },
        },
        {
          name: 'com.example:demo-natives:1.0',
          natives: { windows: 'natives-windows', linux: 'natives-linux', osx: 'natives-osx' },
          downloads: {
            artifact: { path: 'com/example/demo-natives/1.0/demo-natives-1.0.jar', url: `${base}/native.jar`, sha1: hashes.native },
            classifiers: {
              'natives-windows': { path: 'com/example/demo-natives/1.0/demo-natives-1.0-natives-windows.jar', url: `${base}/native.jar`, sha1: hashes.native },
              'natives-linux': { path: 'com/example/demo-natives/1.0/demo-natives-1.0-natives-linux.jar', url: `${base}/native.jar`, sha1: hashes.native },
              'natives-osx': { path: 'com/example/demo-natives/1.0/demo-natives-1.0-natives-osx.jar', url: `${base}/native.jar`, sha1: hashes.native },
            },
          },
        },
      ],
      logging: {
        client: {
          argument: '-Dlog4j.configurationFile=${path}',
          type: 'log4j2-xml',
          file: { id: 'client.xml', url: `${base}/log/client.xml`, sha1: hashes.log, size: logConfig.length },
        },
      },
      arguments: { game: ['--version', '${version_name}'], jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'] },
    }),
  );
  manifestBuffer = Buffer.from(
    JSON.stringify({ versions: [{ id: '1.0', url: `${base}/1.0.json`, sha1: sha1Hex(versionBuffer), type: 'release' }] }),
  );

  const gameDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vega-install-test-'));
  t.after(() => fs.rm(gameDir, { recursive: true, force: true }));
  const stages: string[] = [];
  const ruleCtx = defaultRuleContext();
  const result = await installVersion({
    gameDir,
    versionId: '1.0',
    manifestUrl: `${base}/manifest.json`,
    assetsBaseUrl: `${base}/assets/`,
    ruleContext: ruleCtx,
    concurrency: 4,
    onProgress: (p) => stages.push(p.stage),
  });

  assert.equal(result.versionId, '1.0');
  assert.equal(result.chain.length, 1);
  assert.equal(result.libraries, 3, 'downloads 包含 2 个主 artifact + 1 个 natives classifier jar');
  assert.equal(result.natives, 1);
  assert.equal(result.assets, 2);
  // 下载文件：version json + client + 2 个主 artifact + native classifier + log4j + index + 2 assets = 9
  assert.equal(result.downloadedFiles, 9);
  assert.equal(result.skippedFiles, 0);
  assert.ok(stages.includes('version-json'));
  assert.ok(stages.includes('libraries'));
  assert.ok(stages.includes('assets'));
  assert.equal(stages.at(-1), 'done');

  const read = (rel: string): Promise<Buffer> => fs.readFile(path.join(gameDir, rel));
  assert.equal((await read('versions/1.0/1.0.json')).equals(versionBuffer), true);
  assert.equal((await read('versions/1.0/1.0.jar')).equals(clientJar), true);
  assert.equal((await read('libraries/com/example/demo/1.0/demo-1.0.jar')).equals(libJar), true);
  let nativeClassifier = 'natives-linux';
  if (ruleCtx.os === 'windows') {
    nativeClassifier = 'natives-windows';
  } else if (ruleCtx.os === 'osx') {
    nativeClassifier = 'natives-osx';
  }
  const nativeRel = `libraries/com/example/demo-natives/1.0/demo-natives-1.0-${nativeClassifier}.jar`;
  assert.equal((await read(nativeRel)).equals(nativeJar), true);
  assert.equal((await read('assets/log_configs/client.xml')).equals(logConfig), true);
  assert.equal((await read('assets/indexes/1.json')).equals(indexBuffer), true);
  assert.equal((await read(`assets/objects/${hashes.assetA.slice(0, 2)}/${hashes.assetA}`)).equals(assetA), true);
  assert.equal((await read(`assets/objects/${hashes.assetB.slice(0, 2)}/${hashes.assetB}`)).equals(assetB), true);

  // 重复安装：全部命中校验，跳过 8 个文件
  const second = await installVersion({
    gameDir,
    versionId: '1.0',
    manifestUrl: `${base}/manifest.json`,
    assetsBaseUrl: `${base}/assets/`,
    ruleContext: ruleCtx,
    concurrency: 4,
  });
  assert.equal(second.downloadedFiles, 0);
  assert.equal(second.skippedFiles, 9);
});

test('installVersion：不在 manifest 且本地不存在的自定义版本给出 VERSION_NOT_FOUND', async (t) => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ versions: [] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const gameDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vega-install-missing-'));
  t.after(() => fs.rm(gameDir, { recursive: true, force: true }));
  await assert.rejects(
    () =>
      installVersion({
        gameDir,
        versionId: '1.21.1-fabric',
        manifestUrl: `http://127.0.0.1:${port}/manifest.json`,
        concurrency: 2,
        retries: 0,
      }),
    /不在官方 manifest 中/,
  );
});
