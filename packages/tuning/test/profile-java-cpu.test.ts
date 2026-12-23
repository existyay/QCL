import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PROFILE,
  applyProcessTuning,
  chooseRuntime,
  deriveCapabilities,
  detectJava,
  formatCoreList,
  linuxAffinityPrefix,
  parseAffinity,
  parseJavaVersionOutput,
  parseProfileJson,
  requiredJavaMajor,
  resolveProfile,
} from '@qcl/tuning';
import { makeJava, makeProbe } from './helpers';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

test('resolveProfile：多层档案合并、数组替换、undefined 不覆盖默认值', () => {
  const defaults = { allocation: 'balanced' as const, memory: { mode: 'auto' as const, maxMb: 4096 }, cpu: { gcThreads: 4 }, extraJvmArgs: ['-Ddefault=1'], game: { width: 1280, height: 720 } };
  const perVersion = {
    allocation: 'aggressive' as const,
    memory: { maxMb: 8192 },
    cpu: { affinity: '0-3', priority: 'high' as const },
    extraJvmArgs: ['-Dversion=1'],
    game: { fullscreen: true, env: { A: '1' } },
  };
  const r = resolveProfile(defaults, { cds: { mode: 'create' } as const }, perVersion);
  assert.equal(r.allocation, 'aggressive');
  assert.deepEqual(r.memory, { mode: 'auto', maxMb: 8192 });
  assert.deepEqual(r.cpu, { affinity: '0-3', priority: 'high', gcThreads: 4 });
  assert.deepEqual(r.extraJvmArgs, ['-Dversion=1']);
  assert.equal(r.cds.mode, 'create');
  assert.equal(r.game.width, 1280);
  assert.equal(r.game.fullscreen, true);
  assert.deepEqual(r.game.env, { A: '1' });
  // 默认值不被修改
  assert.equal(DEFAULT_PROFILE.allocation, 'aggressive');
  assert.deepEqual(DEFAULT_PROFILE.memory, { mode: 'auto' });
  assert.deepEqual(DEFAULT_PROFILE.extraJvmArgs, []);

  const empty = resolveProfile();
  assert.equal(empty.allocation, 'aggressive');
  assert.equal(empty.pretouch, true);
  assert.equal(empty.cds.mode, 'auto');
  assert.equal(empty.cpu.priority, 'normal');
});

test('parseProfileJson：容错解析 JSON 文本中的档案对象', () => {
  const p = parseProfileJson('{"allocation":"conservative","gc":"g1","memory":{"mode":"manual","maxMb":6144},"extraJvmArgs":["-Dx=1"]}');
  assert.equal(p.allocation, 'conservative');
  assert.equal(p.gc, 'g1');
  assert.equal(p.memory?.maxMb, 6144);
  assert.deepEqual(p.extraJvmArgs, ['-Dx=1']);
  assert.deepEqual(parseProfileJson('{not json'), {});
  assert.deepEqual(parseProfileJson('[]'), {});
  assert.deepEqual(parseProfileJson(undefined), {});
});

test('parseAffinity / formatCoreList：核心列表与位掩码解析', () => {
  const a = parseAffinity('0-1,3', 6);
  assert.deepEqual(a.coreIds, [0, 1, 3]);
  assert.equal(a.maskHex, '0xb');
  assert.equal(a.warnings.length, 0);

  const mask = parseAffinity('0x3F', 6);
  assert.deepEqual(mask.coreIds, [0, 1, 2, 3, 4, 5]);

  const invalid = parseAffinity('0-9', 6);
  assert.deepEqual(invalid.coreIds, []);
  assert.ok(invalid.warnings.some((w) => w.includes('无法解析')));

  const tooBig = parseAffinity('0x100', 6);
  assert.deepEqual(tooBig.coreIds, []);
  assert.ok(tooBig.warnings.some((w) => w.includes('超出')));

  assert.deepEqual(parseAffinity('', 6).coreIds, []);
  assert.deepEqual(parseAffinity('2, 2 ,4', 6).coreIds, [2, 4]);
  assert.equal(formatCoreList([0, 1, 2, 3, 6]), '0-3,6');
  assert.equal(formatCoreList([1, 3, 5]), '1,3,5');
  assert.equal(formatCoreList([4, 5, 6]), '4-6');
  assert.equal(formatCoreList([]), '');
});

test('linuxAffinityPrefix：仅 Linux 且真实限制核心时生成 taskset 前缀', () => {
  const probeLinux = makeProbe({ platform: 'linux', os: 'linux', osVersion: '6.8.0', logicalCores: 8 });
  const withMask = linuxAffinityPrefix({ affinity: '0-3' }, probeLinux);
  assert.deepEqual(withMask.tasksetPrefix, ['taskset', '-c', '0-3']);
  assert.deepEqual(withMask.selection.coreIds, [0, 1, 2, 3]);

  // 指定全部核心无需 taskset
  assert.deepEqual(linuxAffinityPrefix({ affinity: '0-7' }, probeLinux).tasksetPrefix, []);
  // Windows 不走 taskset
  assert.deepEqual(linuxAffinityPrefix({ affinity: '0-3' }, makeProbe()).tasksetPrefix, []);
  // 空配置
  assert.deepEqual(linuxAffinityPrefix(undefined, probeLinux).tasksetPrefix, []);
});

test('applyProcessTuning：非 Windows 平台不执行外部命令并给出说明', async () => {
  const linux = await applyProcessTuning(12345, { affinity: '0-1', priority: 'high' }, makeProbe({ platform: 'linux', os: 'linux', osVersion: '6.8.0', logicalCores: 4 }));
  assert.ok(linux.applied.some((a) => a.includes('taskset')));
  assert.ok(linux.warnings.some((w) => w.includes('优先级')));

  const mac = await applyProcessTuning(12345, { affinity: '0-1', priority: 'high' }, makeProbe({ platform: 'darwin', os: 'osx', osVersion: '14.0', logicalCores: 4 }));
  assert.equal(mac.applied.length, 0);
  assert.ok(mac.warnings.some((w) => w.includes('macOS')));

  const none = await applyProcessTuning(undefined, { affinity: '0-1' }, makeProbe());
  assert.deepEqual(none.applied, []);
});

test('parseJavaVersionOutput：兼容 8/17/21/25 的输出格式', () => {
  assert.deepEqual(
    parseJavaVersionOutput('java version "1.8.0_401"\nJava(TM) SE Runtime Environment (build 1.8.0_401-b10)\nJava HotSpot(TM) 64-Bit Server VM (build 25.401-b10, mixed mode)'),
    { major: 8, fullVersion: '1.8.0_401', is64Bit: true, vendorHint: 'Oracle' },
  );
  assert.equal(parseJavaVersionOutput('openjdk version "17.0.21" 2026-10-20 LTS\nOpenJDK Runtime Environment Zulu17.70+111-CA')?.major, 17);
  assert.equal(parseJavaVersionOutput('openjdk version "17.0.21" 2026-10-20 LTS\nOpenJDK Runtime Environment Zulu17')?.vendorHint, 'OpenJDK');
  assert.equal(parseJavaVersionOutput('java version "25.0.5.1" 2026-11-17 LTS\nJava(TM) SE Runtime Environment\nJava HotSpot(TM) 64-Bit Server VM')?.major, 25);
  assert.equal(parseJavaVersionOutput('java version "21" 2023-09-19 LTS\nJava HotSpot(TM) 64-Bit Server VM')?.major, 21);
  assert.equal(parseJavaVersionOutput('garbage output'), undefined);
  assert.equal(parseJavaVersionOutput('java version "8.0.392"')?.major, 8, '1. 前缀缺失时仍可解析');
});

test('deriveCapabilities：按主版本给出 Java 能力矩阵', () => {
  assert.deepEqual(deriveCapabilities(8, true, false), {
    zgc: false, generationalZgc: false, shenandoah: false, cdsDynamic: false, autoCreateSharedArchive: false, compressedOops: true, stringDedup: true,
  });
  const c17 = deriveCapabilities(17, true, true);
  assert.equal(c17.zgc, true);
  assert.equal(c17.generationalZgc, false);
  assert.equal(c17.shenandoah, true);
  assert.equal(c17.cdsDynamic, true);
  assert.equal(c17.autoCreateSharedArchive, false);
  const c21 = deriveCapabilities(21, true, false);
  assert.equal(c21.generationalZgc, true);
  assert.equal(c21.shenandoah, false);
  const c32 = deriveCapabilities(21, false, true);
  assert.equal(c32.zgc, false);
  assert.equal(c32.compressedOops, false);
  assert.equal(requiredJavaMajor(undefined), 8);
  assert.equal(requiredJavaMajor({ majorVersion: 21 }), 21);
});

test('chooseRuntime：精确匹配优先、兼容回退并警告、缺失时报错', () => {
  const j8 = makeJava({ major: 8, path: '/jdk8/bin/java' });
  const j17 = makeJava({ major: 17, path: '/jdk17/bin/java' });
  const j21 = makeJava({ major: 21, path: '/jdk21/bin/java' });
  const j25 = makeJava({ major: 25, path: '/jdk25/bin/java' });
  const all = [j8, j17, j21, j25];

  const exact = chooseRuntime(all, 21);
  assert.equal(exact.runtime?.path, '/jdk21/bin/java');
  assert.equal(exact.warning, undefined);

  const fallback = chooseRuntime([j17, j25], 21);
  assert.equal(fallback.runtime?.path, '/jdk25/bin/java');
  assert.ok(fallback.warning?.includes('回退'));

  const oldMc = chooseRuntime([j17, j25], 8);
  assert.equal(oldMc.runtime?.path, '/jdk17/bin/java');
  assert.ok(oldMc.warning?.includes('Java 8'));

  const missing = chooseRuntime([j17], 21);
  assert.equal(missing.runtime, undefined);
  assert.ok(missing.error?.includes('需要 Java 21'));

  const override = chooseRuntime(all, 21, { javaPathOverride: '/jdk17/bin/java' });
  assert.equal(override.runtime?.path, '/jdk17/bin/java');
  assert.ok(override.warning?.includes('需要 Java 21+'));
  // Windows 路径大小写不敏感由平台决定；此处以 Linux 风格路径测试不存在的情况
  const overrideMissing = chooseRuntime(all, 21, { javaPathOverride: '/nope/bin/java' });
  assert.equal(overrideMissing.runtime, undefined);
  assert.ok(overrideMissing.error?.includes('不可用'));
});

test('parseProfileJson 之外的 live 探测：detectJava 能识别本机 java（无则跳过）', async (t) => {
  let javaPath: string | undefined;
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, ['java'], { encoding: 'utf8' });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 0);
    if (first && fs.existsSync(first)) javaPath = first;
  } catch {
    // 环境无 java：跳过 live 探测
  }
  if (!javaPath) {
    t.skip('本机 PATH 中没有 java');
    return;
  }
  const info = await detectJava(javaPath);
  assert.ok(info.major >= 8);
  assert.equal(typeof info.is64Bit, 'boolean');
  assert.equal(info.path, path.resolve(javaPath));
  assert.equal(info.capabilities.zgc, info.major >= 17 && info.is64Bit);
  // 真实能力探测：Oracle JDK 25 不含 Shenandoah
  assert.equal(typeof info.capabilities.shenandoah, 'boolean');
});
