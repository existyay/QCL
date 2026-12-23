import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { versionDir, offlineUuid, clientJarPath } from '@qcl/core';
import { QclService } from '@qcl/service';
import type { LaunchExitEvent, LaunchLogEvent } from '@qcl/service';

function hasExecutable(name: string): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function writeJarFromDir(classesDir: string, jarPath: string): void {
  const zip = new AdmZip();
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : [full];
  });
  for (const file of walk(classesDir)) zip.addFile(path.relative(classesDir, file).replace(/\\/g, '/'), fs.readFileSync(file));
  zip.writeZip(jarPath);
}

test('QclService：listInstances / previewLaunch / launch 端到端（真实 Java + 日志事件 + 档案持久化）', { timeout: 120_000 }, async (t) => {
  if (!hasExecutable('java') || !hasExecutable('javac')) {
    t.skip('环境缺少 java/javac');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-service-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const dataDir = path.join(tmp, 'data');
  const gameDir = path.join(tmp, 'game');
  const versionId = 'demo-svc';

  const classes = path.join(tmp, 'classes');
  fs.mkdirSync(classes, { recursive: true });
  execFileSync('javac', ['--release', '8', '-encoding', 'UTF-8', '-d', classes, path.resolve('tests/fixtures/demo/Main.java')], { stdio: 'pipe' });
  const jar = path.join(tmp, 'demo.jar');
  writeJarFromDir(classes, jar);
  const vDir = versionDir(gameDir, versionId);
  fs.mkdirSync(vDir, { recursive: true });
  fs.mkdirSync(path.dirname(clientJarPath(gameDir, versionId)), { recursive: true });
  fs.copyFileSync(jar, clientJarPath(gameDir, versionId));
  fs.writeFileSync(
    path.join(vDir, `${versionId}.json`),
    JSON.stringify({
      id: versionId,
      type: 'release',
      mainClass: 'demo.Main',
      assetIndex: { id: 'demo' },
      libraries: [],
      arguments: {
        game: ['--username', '${auth_player_name}', '--version', '${version_name}', '--uuid', '${auth_uuid}'],
        jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}'],
      },
    }),
    'utf8',
  );

  const service = new QclService({ dataDir, gameDir });
  t.after(() => {
    service.stop();
  });
  assert.equal(service.gameDir, gameDir);

  // listInstances
  const instances = await service.listInstances();
  assert.equal(instances.length, 1);
  assert.equal(instances[0]?.id, versionId);
  assert.equal(instances[0]?.loader, 'vanilla');
  assert.equal(instances[0]?.javaMajor, 8, '缺少 javaVersion 时按 Mojang 历史默认 Java 8');
  assert.equal(instances[0]?.packClass, 'vanilla');

  // 保存档案并预览：强制 aggressive + heavy + manual heap 1024 + G1 + 打开 CDS
  service.saveVersionProfile(versionId, { allocation: 'aggressive', packProfile: 'heavy', loader: 'fabric', modCount: 120, memory: { mode: 'manual', maxMb: 1024 }, gc: 'g1', cds: { mode: 'auto' }, javaPath: undefined });
  assert.equal(fs.existsSync(path.join(dataDir, 'settings.json')), true);
  const preview = await service.previewLaunch(versionId, 'Steve');
  assert.equal(preview.plan.heapMb, 1024);
  assert.equal(preview.plan.gcKind, 'g1');
  assert.equal(preview.loader, 'fabric');
  assert.equal(preview.modCount, 120);
  assert.equal(preview.plan.packClass, 'heavy');
  assert.ok(preview.args.includes('-Xmx1024m'));
  assert.ok(preview.args.includes('-XX:+UseG1GC'));
  assert.ok(preview.commandLine.includes('-Xmx1024m'));
  assert.equal(preview.commandLine.includes('--username'), true);
  assert.equal(preview.commandLine.includes('demo.Main'), true);
  assert.equal(fs.existsSync(path.join(dataDir, 'cds')), false, '预演不应创建目录或启动进程');
  assert.equal(preview.cdsArchiveFile.startsWith(path.join(dataDir, 'cds')), true);

  // 启动真实进程并收集事件
  const logs: LaunchLogEvent[] = [];
  let exitEvent: LaunchExitEvent | undefined;
  service.on('log', (e: LaunchLogEvent) => logs.push(e));
  const exitPromise = new Promise<LaunchExitEvent>((resolve) => {
    service.on('exit', (e: LaunchExitEvent) => {
      exitEvent = e;
      resolve(e);
    });
  });
  const info = await service.launch(versionId, 'Steve');
  assert.equal(typeof info.pid, 'number');
  assert.equal(info.versionId, versionId);
  assert.equal(info.heapMb, 1024);
  assert.equal(info.gcKind, 'g1');
  assert.equal(fs.existsSync(info.logFile), true);

  // 启动中再次 launch 必须被拒绝
  await assert.rejects(() => service.launch(versionId, 'Steve'), /已有实例正在运行/);

  const exit = await exitPromise;
  assert.equal(exit.code, 0, logs.map((l) => l.text).join(''));
  assert.equal(exit.error, undefined);
  assert.equal(exit.killedByLauncher, false);
  assert.equal(exitEvent?.versionId, versionId);

  const allText = logs.map((l) => l.text).join('');
  assert.ok(allText.includes(`OFFLINE_UUID=${offlineUuid('Steve')}`), allText);
  assert.ok(allText.includes('MAXHEAP='), allText);
  assert.ok(allText.includes('[QCL] 启动'), '应包含系统日志');
  assert.ok(logs.some((l) => l.stream === 'stdout' && l.text.includes('ARGS=')));
  assert.equal(fs.existsSync(path.join(dataDir, 'cds')), true, '启动时应自动创建 CDS 目录');
  assert.ok(fs.readFileSync(info.logFile, 'utf8').includes('OFFLINE_UUID='), '日志应落盘');
  assert.equal(service.getActiveLaunch(), undefined);

  // 第二次启动：CDS 归档应已由 Java 19+ 的 AutoCreateSharedArchive 生成（真实 JVM 支持时）
  const preview2 = await service.previewLaunch(versionId, 'Steve');
  assert.equal(preview2.plan.heapMb, 1024);
  assert.equal(preview2.cdsArchiveFile, preview.cdsArchiveFile);
  assert.equal(service.getConfigSnapshot().config.lastUsername, 'Steve');

  // 重置档案
  service.resetVersionProfile(versionId);
  assert.equal(service.getConfigSnapshot().config.profiles[versionId], undefined);
});
