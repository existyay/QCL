import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planMemory, planTuning, resolveProfile, type LaunchProfile, type PlanTuningInput, type SystemProbe } from '@qcl/tuning';
import type { MakeJavaInput } from './helpers';
import { makeJava, makeProbe } from './helpers';

function flagsFor(profile: LaunchProfile, opts: { probe?: Partial<SystemProbe>; java?: MakeJavaInput; heapMb?: number; cdsArchiveFile?: string; cdsArchiveExists?: boolean } = {}) {
  const probe = makeProbe(opts.probe);
  const java = makeJava(opts.java);
  const resolved = resolveProfile(profile);
  if (resolved.packProfile === undefined && resolved.loader === undefined && resolved.modCount === undefined) {
    // 默认按大型整合包场景评估 flags 集合（与真实大整合包调优一致）
    resolved.packProfile = 'heavy';
    resolved.loader = 'fabric';
    resolved.modCount = 120;
  }
  if (opts.heapMb !== undefined && resolved.memory.mode !== 'manual') {
    resolved.memory = { ...resolved.memory, mode: 'manual', maxMb: opts.heapMb };
  }
  const input: PlanTuningInput = { probe, java, profile: resolved };
  if (opts.cdsArchiveFile) input.cdsArchiveFile = opts.cdsArchiveFile;
  if (opts.cdsArchiveExists !== undefined) input.cdsArchiveExists = opts.cdsArchiveExists;
  return planTuning(input);
}

test('G1 调优参数集：内存、GC、JIT、CDS 参数完整且附带理由', () => {
  const plan = flagsFor(
    { gc: 'g1', allocation: 'aggressive', pretouch: true, stringDedup: true, cds: { mode: 'auto' } },
    { java: { major: 21 }, cdsArchiveFile: 'C:/data/cds/x.jsa' },
  );
  const flags = plan.flags.flags;
  for (const expected of [
    '-Xmx10240m', '-Xms10240m',
    '-XX:MetaspaceSize=384m', '-XX:MaxMetaspaceSize=1536m', '-XX:MaxDirectMemorySize=1280m',
    '-XX:ReservedCodeCacheSize=384m', '-Xss2048k', '-XX:+AlwaysPreTouch', '-XX:+UseCompressedOops',
    '-XX:+PerfDisableSharedMem', '-XX:+UnlockExperimentalVMOptions', '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled',
    '-XX:MaxGCPauseMillis=130', '-XX:+DisableExplicitGC', '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40',
    '-XX:G1HeapRegionSize=4m', '-XX:G1ReservePercent=15', '-XX:G1HeapWastePercent=5', '-XX:G1MixedGCCountTarget=4',
    '-XX:InitiatingHeapOccupancyPercent=20', '-XX:G1MixedGCLiveThresholdPercent=90', '-XX:G1RSetUpdatingPauseTimePercent=5',
    '-XX:SurvivorRatio=32', '-XX:MaxTenuringThreshold=1', '-XX:+UseStringDeduplication',
    '-XX:ParallelGCThreads=8', '-XX:ConcGCThreads=2', '-XX:+TieredCompilation', '-XX:CICompilerCount=9',
    '-XX:+AutoCreateSharedArchive', '-XX:SharedArchiveFile=C:/data/cds/x.jsa',
  ]) {
    assert.ok(flags.includes(expected), `缺少 ${expected}`);
  }
  assert.equal(plan.gcKind, 'g1');
  // 每个生成的 flag 都能在 rationale 里找到解释
  for (const f of flags) {
    assert.ok(plan.flags.rationale.some((r) => r.flag === f), `${f} 缺少 rationale`);
  }
  assert.ok(plan.rationale.length > flags.length);
  assert.equal(plan.warnings.length, 0, plan.warnings.join('\n'));
});

test('G1HeapRegionSize 随堆大小取 2 的幂（1..32 MB）', () => {
  const regionOf = (heapMb: number): string | undefined => {
    const plan = flagsFor({ gc: 'g1', cds: { mode: 'off' }, stringDedup: false }, { java: { major: 21 }, heapMb, probe: { availableRamMb: 60000, totalRamMb: 65536, physicalCores: 16, logicalCores: 32 } });
    return plan.flags.flags.find((f) => f.startsWith('-XX:G1HeapRegionSize='));
  };
  assert.equal(regionOf(2048), '-XX:G1HeapRegionSize=1m');
  assert.equal(regionOf(8192), '-XX:G1HeapRegionSize=4m');
  assert.equal(regionOf(16384), '-XX:G1HeapRegionSize=8m');
  assert.equal(regionOf(32768), '-XX:G1HeapRegionSize=16m');
  assert.ok(flagsFor({ gc: 'g1', cds: { mode: 'off' }, stringDedup: false }, { java: { major: 21 }, heapMb: 10240 }).flags.flags.every((f) => !f.includes('UseStringDeduplication')), '关闭 stringDedup 后不应出现去重参数');
});

test('ZGC 参数：Java 21/22 需 ZGenerational，Java 23+ 分代默认不再传该参数', () => {
  const java21Plan = flagsFor({ gc: 'auto', allocation: 'aggressive', cds: { mode: 'off' } }, { java: { major: 21 } });
  assert.equal(java21Plan.gcKind, 'zgc');
  const f21 = java21Plan.flags.flags;
  assert.ok(f21.includes('-XX:+UseZGC'));
  assert.ok(f21.includes('-XX:+ZGenerational'));
  assert.ok(f21.includes('-XX:+UnlockExperimentalVMOptions'));
  assert.ok(f21.includes('-XX:SoftMaxHeapSize=8960m'), '10240 - 1024（12% 上限 4096）');
  assert.ok(f21.includes('-XX:ParallelGCThreads=8'));
  assert.ok(f21.includes('-XX:ConcGCThreads=2'));
  assert.ok(f21.includes('-XX:+AlwaysPreTouch'));
  assert.ok(f21.includes('-XX:+UseCompressedOops'));
  assert.equal(f21.includes('-XX:+UseStringDeduplication'), false, 'ZGC 不叠加字符串去重参数');

  const java23Plan = flagsFor({ gc: 'auto', allocation: 'aggressive', cds: { mode: 'off' } }, { java: { major: 23 } });
  assert.equal(java23Plan.gcKind, 'zgc');
  assert.ok(java23Plan.flags.flags.includes('-XX:+UseZGC'));
  assert.equal(java23Plan.flags.flags.includes('-XX:+ZGenerational'), false);

  const java25Plan = flagsFor({ gc: 'zgc', allocation: 'aggressive', cds: { mode: 'off' } }, { java: { major: 25 } });
  assert.equal(java25Plan.gcKind, 'zgc');
  assert.equal(java25Plan.flags.flags.includes('-XX:+ZGenerational'), false);
  assert.equal(java25Plan.warnings.length, 0, java25Plan.warnings.join('\n'));
});

test('Shenandoah / Parallel / Serial 参数按能力生成', () => {
  const shen = flagsFor({ gc: 'shenandoah', cds: { mode: 'off' } }, { java: { major: 17, capabilities: { shenandoah: true } } });
  assert.equal(shen.gcKind, 'shenandoah');
  assert.ok(shen.flags.flags.includes('-XX:+UseShenandoahGC'));
  assert.ok(shen.flags.flags.includes('-XX:ParallelGCThreads=8'));
  assert.equal(shen.flags.flags.includes('-XX:+UseStringDeduplication'), false);

  const parallel = flagsFor({ gc: 'parallel', cds: { mode: 'off' } }, { java: { major: 21 } });
  assert.ok(parallel.flags.flags.includes('-XX:+UseParallelGC'));
  const serial = flagsFor({ gc: 'serial', cds: { mode: 'off' } }, { java: { major: 21 } });
  assert.ok(serial.flags.flags.includes('-XX:+UseSerialGC'));
});

test('堆 ≥ 32 GB 时显式关闭压缩指针；32 位 Java 不输出压缩指针参数', () => {
  const huge = flagsFor({ gc: 'g1', cds: { mode: 'off' } }, { java: { major: 21 }, heapMb: 36864, probe: { totalRamMb: 65536, availableRamMb: 60000 } });
  assert.ok(huge.flags.flags.includes('-XX:-UseCompressedOops'));
  assert.equal(huge.flags.flags.includes('-XX:+UseCompressedOops'), false);
  assert.ok(huge.warnings.some((w) => w.includes('32 GB')));

  const j32 = flagsFor({ gc: 'g1', cds: { mode: 'off' } }, { java: { major: 8, is64Bit: false }, heapMb: 1024 });
  assert.equal(j32.flags.flags.some((f) => f.includes('CompressedOops')), false);
  assert.equal(j32.flags.flags.includes('-XX:+TieredCompilation'), false);
});

test('CDS 策略：Java 19+ 自动归档、Java 13–18 两阶段、Java <13 跳过', () => {
  const arch = 'C:/data/cds/x.jsa';
  // Java 21：auto/create → AutoCreateSharedArchive
  for (const mode of ['auto', 'create'] as const) {
    const p = flagsFor({ gc: 'g1', cds: { mode } }, { java: { major: 21 }, cdsArchiveFile: arch });
    assert.ok(p.flags.flags.includes('-XX:+AutoCreateSharedArchive'));
    assert.ok(p.flags.flags.includes(`-XX:SharedArchiveFile=${arch}`));
  }
  // Java 21 use 模式：存在才用，且不使用 AutoCreate
  const useExisting = flagsFor({ gc: 'g1', cds: { mode: 'use' } }, { java: { major: 21 }, cdsArchiveFile: arch, cdsArchiveExists: true });
  assert.ok(useExisting.flags.flags.includes(`-XX:SharedArchiveFile=${arch}`));
  assert.ok(useExisting.flags.flags.includes('-Xshare:auto'));
  assert.equal(useExisting.flags.flags.includes('-XX:+AutoCreateSharedArchive'), false);
  const useMissing = flagsFor({ gc: 'g1', cds: { mode: 'use' } }, { java: { major: 21 }, cdsArchiveFile: arch, cdsArchiveExists: false });
  assert.equal(useMissing.flags.flags.some((f) => f.includes('SharedArchive')), false);
  assert.ok(useMissing.warnings.some((w) => w.includes('CDS 归档不存在')));

  // Java 17：不存在 → ArchiveClassesAtExit；存在 → SharedArchiveFile + Xshare:auto
  const j17Create = flagsFor({ gc: 'g1', cds: { mode: 'auto' } }, { java: { major: 17 }, cdsArchiveFile: arch, cdsArchiveExists: false });
  assert.ok(j17Create.flags.flags.includes(`-XX:ArchiveClassesAtExit=${arch}`));
  const j17Use = flagsFor({ gc: 'g1', cds: { mode: 'auto' } }, { java: { major: 17 }, cdsArchiveFile: arch, cdsArchiveExists: true });
  assert.ok(j17Use.flags.flags.includes(`-XX:SharedArchiveFile=${arch}`));
  assert.ok(j17Use.flags.flags.includes('-Xshare:auto'));

  // Java 11：动态 CDS 不可用
  const j11 = flagsFor({ gc: 'g1', cds: { mode: 'auto' } }, { java: { major: 11 }, cdsArchiveFile: arch });
  assert.equal(j11.flags.flags.some((f) => f.includes('SharedArchive') || f.includes('ArchiveClassesAtExit')), false);
  assert.ok(j11.warnings.some((w) => w.includes('动态 CDS')));

  // off 模式：完全不出 CDS 参数
  const off = flagsFor({ gc: 'g1', cds: { mode: 'off' } }, { java: { major: 21 }, cdsArchiveFile: arch });
  assert.equal(off.flags.flags.some((f) => f.includes('SharedArchive') || f.includes('Xshare')), false);

  // 归档路径来自 archivePath 时优先于 cdsArchiveFile
  const custom = flagsFor({ gc: 'g1', cds: { mode: 'auto', archivePath: 'D:/custom.jsa' } }, { java: { major: 21 }, cdsArchiveFile: arch });
  assert.ok(custom.flags.flags.includes('-XX:SharedArchiveFile=D:/custom.jsa'));
});

test('大页：透明大页仅 Linux；显式大页带警告；非 Linux 忽略透明大页', () => {
  const linux = flagsFor({ gc: 'g1', hugePages: 'transparent', cds: { mode: 'off' } }, { probe: { platform: 'linux', os: 'linux', osVersion: '6.8.0' } });
  assert.ok(linux.flags.flags.includes('-XX:+UseTransparentHugePages'));
  assert.equal(linux.warnings.length, 0, linux.warnings.join('\n'));

  const win = flagsFor({ gc: 'g1', hugePages: 'transparent', cds: { mode: 'off' } });
  assert.equal(win.flags.flags.includes('-XX:+UseTransparentHugePages'), false);
  assert.ok(win.warnings.some((w) => w.includes('仅 Linux')));

  const explicit = flagsFor({ gc: 'g1', hugePages: 'explicit', cds: { mode: 'off' } });
  assert.ok(explicit.flags.flags.includes('-XX:+UseLargePages'));
  assert.ok(explicit.warnings.some((w) => w.includes('SeLockMemoryPrivilege') || w.includes('大页')));
});

test('JIT 细调：编译线程数、CompileThresholdScaling、线程数与 CPU 核心数', () => {
  const plan = flagsFor(
    { gc: 'g1', cds: { mode: 'off' }, jit: { compileThresholdScaling: 0.8, compilerThreads: 3 }, cpu: { gcThreads: 4 } },
    { java: { major: 21 }, probe: { physicalCores: 6, logicalCores: 6 } },
  );
  const flags = plan.flags.flags;
  assert.ok(flags.includes('-XX:CICompilerCount=3'));
  assert.ok(flags.includes('-XX:CompileThresholdScaling=0.8'));
  assert.ok(flags.includes('-XX:ParallelGCThreads=4'));
  assert.ok(flags.includes('-XX:ConcGCThreads=1'));

  const invalid = flagsFor({ gc: 'g1', cds: { mode: 'off' }, jit: { compileThresholdScaling: 99 } }, { java: { major: 21 } });
  assert.equal(invalid.flags.flags.some((f) => f.includes('CompileThresholdScaling')), false);
  assert.ok(invalid.warnings.some((w) => w.includes('CompileThresholdScaling')));
});

test('extraJvmArgs 追加并去重；jvmArgsOverride 完全接管调优参数', () => {
  const withExtra = flagsFor({ gc: 'g1', cds: { mode: 'off' }, extraJvmArgs: ['-Ddemo=1', '  ', '-XX:+UseG1GC', '-Ddemo=1', '-Dfile.encoding=UTF-8'] }, { java: { major: 21 } });
  const flags = withExtra.flags.flags;
  assert.equal(flags.filter((f) => f === '-Ddemo=1').length, 1);
  assert.ok(flags.includes('-Dfile.encoding=UTF-8'));
  assert.equal(flags.filter((f) => f === '-XX:+UseG1GC').length, 1);

  const override = flagsFor({ jvmArgsOverride: ['-Xmx12G', '-XX:+UseSerialGC'], extraJvmArgs: ['-Dignored=true'] }, { java: { major: 21 } });
  const ovFlags = override.flags.flags;
  assert.deepEqual(ovFlags, ['-Xmx12G', '-XX:+UseSerialGC']);
  assert.equal(ovFlags.some((f) => f.includes('AlwaysPreTouch')), false);
  assert.ok(override.rationale.some((r) => r.category === 'override'));
});

test('内存分配仍为无解析 manual 计划提供一致的 Xmx', () => {
  const probe = makeProbe({ availableRamMb: 12000, totalRamMb: 16384 });
  const java = makeJava({ major: 21 });
  const profile = resolveProfile({ memory: { mode: 'manual', maxMb: 8192 }, gc: 'g1', cds: { mode: 'off' } });
  const memory = planMemory({ probe, java, profile });
  assert.equal(memory.heapMb, 8192);
});
