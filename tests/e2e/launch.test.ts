import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  assembleLaunchArgs,
  buildArguments,
  clientJarPath,
  defaultRuleContext,
  extractNatives,
  loadVersion,
  nativesDir,
  offlineAuth,
  offlineUuid,
  resolveLibraries,
  spawnJava,
  versionDir,
  type JavaProcessHandle,
  type VersionJson,
} from '@qcl/core';
import {
  discoverRuntimes,
  planTuning,
  probeSystem,
  resolveProfile,
  type GcKind,
} from '@qcl/tuning';

const FIXTURE_MAIN = path.resolve('tests/fixtures/demo/Main.java');

function hasExecutable(name: string): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeTmp(prefix: string, t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function writeJarFromDir(classesDir: string, jarPath: string): void {
  const zip = new AdmZip();
  for (const file of walkFiles(classesDir)) {
    zip.addFile(path.relative(classesDir, file).replace(/\\/g, '/'), fs.readFileSync(file));
  }
  zip.writeZip(jarPath);
}

function writeNativeJar(file: string, osKey: string): string {
  const zip = new AdmZip();
  const nativeName = osKey === 'windows' ? 'demo.dll' : osKey === 'osx' ? 'libdemo.dylib' : 'libdemo.so';
  zip.addFile(nativeName, Buffer.from('native', 'utf8'));
  zip.addFile('META-INF/MANIFEST.MF', Buffer.from('x'));
  zip.writeZip(file);
  return nativeName;
}

test('实机启动：完整参数构建 + 真实 Java 进程 + natives 解压 + 离线 UUID 与 Java 一致', { timeout: 120_000 }, async (t) => {
  if (!hasExecutable('java') || !hasExecutable('javac')) {
    t.skip('环境缺少 java/javac');
    return;
  }
  const probe = await probeSystem();
  const { runtimes, failed } = await discoverRuntimes({ probeShenandoah: true });
  assert.ok(runtimes.length > 0, `未发现 Java 运行时：${failed.map((f) => f.path).join(', ')}`);
  const java = runtimes[runtimes.length - 1]!;
  assert.ok(java.major >= 8);

  const tmp = makeTmp('vega-e2e-', t);
  const classesDir = path.join(tmp, 'classes');
  fs.mkdirSync(classesDir, { recursive: true });
  execFileSync('javac', ['-encoding', 'UTF-8', '-d', classesDir, FIXTURE_MAIN], { stdio: 'pipe' });
  const clientJarBuild = path.join(tmp, 'demo.jar');
  writeJarFromDir(classesDir, clientJarBuild);

  const gameDir = path.join(tmp, 'game');
  const versionId = 'demo';
  const vDir = versionDir(gameDir, versionId);
  fs.mkdirSync(vDir, { recursive: true });
  fs.copyFileSync(clientJarBuild, clientJarPath(gameDir, versionId));

  const osKey = probe.os;
  const classifier = `natives-${osKey}`;
  const nativeJarRel = `com/vega/demo-natives/1.0/demo-natives-1.0-${classifier}.jar`;
  const nativeJarAbs = path.join(gameDir, 'libraries', nativeJarRel);
  fs.mkdirSync(path.dirname(nativeJarAbs), { recursive: true });
  const nativeFileName = writeNativeJar(nativeJarAbs, osKey);

  const libRel = 'com/vega/demo-lib/1.0/demo-lib-1.0.jar';
  const libAbs = path.join(gameDir, 'libraries', libRel);
  fs.mkdirSync(path.dirname(libAbs), { recursive: true });
  fs.copyFileSync(clientJarBuild, libAbs);

  const version: VersionJson = {
    id: versionId,
    type: 'release',
    mainClass: 'demo.Main',
    javaVersion: { majorVersion: java.major },
    assetIndex: { id: 'demo-assets' },
    libraries: [
      {
        name: 'com.vega:demo-lib:1.0',
        downloads: { artifact: { path: libRel, url: 'https://example.invalid/demo-lib.jar', sha1: 'unused' } },
      },
      {
        name: 'com.vega:demo-natives:1.0',
        natives: { windows: 'natives-windows', osx: 'natives-osx', linux: 'natives-linux' },
        downloads: {
          artifact: { path: 'com/vega/demo-natives/1.0/demo-natives-1.0.jar', url: 'https://example.invalid/n.jar' },
          classifiers: {
            'natives-windows': { path: nativeJarRel, url: 'https://example.invalid/n-win.jar' },
            'natives-osx': { path: nativeJarRel, url: 'https://example.invalid/n-mac.jar' },
            'natives-linux': { path: nativeJarRel, url: 'https://example.invalid/n-linux.jar' },
          },
        },
      },
    ],
    arguments: {
      game: [
        '--username', '${auth_player_name}',
        '--version', '${version_name}',
        '--gameDir', '${game_directory}',
        '--assetsDir', '${assets_root}',
        '--assetIndex', '${assets_index_name}',
        '--uuid', '${auth_uuid}',
        '--accessToken', '${auth_access_token}',
        '--userType', '${user_type}',
        {
          rules: [{ action: 'allow', features: { has_custom_resolution: true } }],
          value: ['--width', '${resolution_width}', '--height', '${resolution_height}'],
        },
        { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' },
        { rules: [{ action: 'allow', os: { name: 'windows' } }], value: '--windows-only' },
        { rules: [{ action: 'allow', os: { name: 'osx' } }], value: '--macos-only' },
        { rules: [{ action: 'allow', os: { name: 'linux' } }], value: '--linux-only' },
      ],
      jvm: ['-Djava.library.path=${natives_directory}', '-Ddemo.launcher=${launcher_name}', '-cp', '${classpath}'],
    },
  };
  fs.writeFileSync(path.join(vDir, `${versionId}.json`), JSON.stringify(version, null, 2), 'utf8');

  const ruleCtx = defaultRuleContext();
  const loaded = await loadVersion(gameDir, versionId);
  const libs = resolveLibraries(loaded.version.libraries, ruleCtx);
  const nativeJars = libs.nativeJars.map((j) => ({ ...j, path: path.join(gameDir, 'libraries', j.path) }));
  const extracted = extractNatives(nativeJars, nativesDir(gameDir, versionId));
  assert.equal(extracted, 1, '应解压一个 native 文件（META-INF 被过滤）');
  const extractedFile = path.join(nativesDir(gameDir, versionId), nativeFileName);
  assert.equal(fs.existsSync(extractedFile), true);

  const profile = resolveProfile({
    allocation: 'aggressive',
    gc: 'g1',
    packProfile: 'heavy',
    loader: 'fabric',
    modCount: 120,
    pretouch: true,
    stringDedup: true,
    cds: { mode: 'auto' },
  });
  const cdsFile = path.join(tmp, 'cds', 'demo-vega.jsa');
  const plan = planTuning({ probe, java, profile, versionId, cdsArchiveFile: cdsFile });
  assert.equal(plan.gcKind, 'g1');
  assert.ok(plan.heapMb >= 512);

  const auth = offlineAuth('Steve');
  const classpath = [...libs.classpath.map((a) => path.join(gameDir, 'libraries', a.path)), clientJarPath(gameDir, versionId)];
  const built = buildArguments({
    version: loaded.version,
    gameDir,
    assetsDir: path.join(gameDir, 'assets'),
    nativesDir: nativesDir(gameDir, versionId),
    classpath,
    libraryDirectory: path.join(gameDir, 'libraries'),
    auth,
    resolution: { width: 1280, height: 720 },
    launcherName: 'QCL',
    launcherVersion: '1.0.0',
    ruleContext: ruleCtx,
  });
  const args = assembleLaunchArgs({
    versionJvmArgs: built.jvmArgs,
    tuningJvmArgs: plan.flags.flags,
    mainClass: loaded.version.mainClass ?? 'demo.Main',
    gameArgs: built.gameArgs,
    classpath,
  });

  let stdout = '';
  let stderr = '';
  const handle: JavaProcessHandle = spawnJava({
    javaPath: java.path,
    args,
    cwd: gameDir,
    onStdout: (s) => (stdout += s),
    onStderr: (s) => (stderr += s),
  });
  let exitTimer: NodeJS.Timeout | undefined;
  const exit = await Promise.race([
    handle.exit,
    new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>((resolve) => {
      exitTimer = setTimeout(() => {
        handle.stop();
        resolve({ code: null, signal: null, error: 'timeout' });
      }, 60_000);
    }),
  ]);
  if (exitTimer) clearTimeout(exitTimer);
  assert.equal(exit.error, undefined, stderr);
  assert.equal(exit.code, 0, `stderr:\n${stderr}\nstdout:\n${stdout}`);

  const lines = Object.fromEntries(
    stdout.split(/\r?\n/).filter((l) => l.includes('=')).map((l) => {
      const idx = l.indexOf('=');
      return [l.slice(0, idx), l.slice(idx + 1)];
    }),
  );
  const maxHeap = Number(lines.MAXHEAP);
  assert.ok(Number.isFinite(maxHeap), stdout);
  const maxHeapMb = maxHeap / (1024 * 1024);
  assert.ok(maxHeapMb <= plan.heapMb + 1, `Runtime.maxMemory=${maxHeapMb} MB 不应超过 -Xmx${plan.heapMb}m`);
  assert.ok(maxHeapMb >= plan.heapMb * 0.85, `Runtime.maxMemory=${maxHeapMb} MB 远低于 -Xmx${plan.heapMb}m`);

  const gcs = lines.GCS ?? '';
  assert.ok(gcs.includes(`-Xmx${plan.heapMb}m`), gcs);
  assert.ok(gcs.includes(`-Xms${plan.minHeapMb}m`), gcs);
  assert.ok(gcs.includes('-XX:+UseG1GC'), gcs);
  assert.ok(gcs.includes('-XX:+AlwaysPreTouch'), gcs);
  assert.ok(gcs.includes('-Ddemo.launcher=QCL'), gcs);
  assert.equal(gcs.includes('-XX:+UseZGC'), false);
  assert.equal((gcs.match(/-Xmx/g) ?? []).length, 1, '不应出现重复 -Xmx');
  assert.ok(gcs.includes(`-Djava.library.path=${nativesDir(gameDir, versionId)}`), gcs);

  const gameArgs = (lines.ARGS ?? '').split('|');
  assert.ok(gameArgs.includes('--username') && gameArgs.includes('Steve'), lines.ARGS);
  assert.ok(gameArgs.includes('--version') && gameArgs.includes('demo'), lines.ARGS);
  assert.ok(gameArgs.includes('--width') && gameArgs.includes('1280'), lines.ARGS);
  assert.ok(gameArgs.includes('--height') && gameArgs.includes('720'), lines.ARGS);
  assert.equal(gameArgs.includes('--demo'), false);
  assert.equal(gameArgs.includes('--macos-only'), osKey === 'osx');
  assert.equal(gameArgs.includes('--windows-only'), osKey === 'windows');
  assert.equal(gameArgs.includes('--linux-only'), osKey === 'linux');

  assert.equal(lines.OFFLINE_UUID, offlineUuid('Steve'));
  assert.equal(lines.NATIVES, nativesDir(gameDir, versionId));
});

test('真实 JVM 校验：所有已安装 Java 上的 G1/ZGC/Shenandoah 调优参数都能被接受', { timeout: 120_000 }, async (t) => {
  if (!hasExecutable('java')) {
    t.skip('环境缺少 java');
    return;
  }
  const probe = await probeSystem();
  const { runtimes } = await discoverRuntimes({ probeShenandoah: true });
  assert.ok(runtimes.length > 0);
  const results: string[] = [];
  for (const java of runtimes) {
    const gcs: GcKind[] = ['g1'];
    if (java.capabilities.zgc) gcs.push('zgc');
    if (java.capabilities.shenandoah) gcs.push('shenandoah');
    for (const gc of gcs) {
      const profile = resolveProfile({
        gc,
        memory: { mode: 'manual', maxMb: 512 },
        pretouch: true,
        stringDedup: true,
        cds: { mode: 'off' },
      });
      const plan = planTuning({ probe, java, profile, packClass: 'vanilla' });
      // 真实执行：任何非法/废弃参数都会让 JVM 以非 0 退出；java -version 输出在 stderr
      const run = spawnSync(java.path, [...plan.flags.flags, '-version'], { encoding: 'utf8' });
      const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
      assert.equal(run.status, 0, `${java.path} [${gc}] 退出码 ${run.status}: ${output}`);
      assert.match(output, /version "/, `${java.path} [${gc}] 输出异常: ${output}`);
      results.push(`java ${java.major} ${gc} heap=${plan.heapMb}`);
    }
  }
  assert.ok(results.length > 0);
});
