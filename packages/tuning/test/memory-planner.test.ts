import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPack,
  cdsArchivePath,
  gcDisplayName,
  planMemory,
  planTuning,
  resolveProfile,
  selectGc,
} from '@qcl/tuning';
import { makeJava, makeProbe } from './helpers';

test('classifyPack：按加载器与 mod 数量分级', () => {
  assert.equal(classifyPack('vanilla', 0), 'vanilla');
  assert.equal(classifyPack('fabric', 0), 'light');
  assert.equal(classifyPack('fabric', 20), 'light');
  assert.equal(classifyPack('forge', 26), 'heavy');
  assert.equal(classifyPack('forge', 100), 'heavy');
  assert.equal(classifyPack('neoforge', 101), 'insane');
  assert.equal(classifyPack('neoforge', 250), 'insane');
  assert.equal(classifyPack('fabric', 400), 'mega');
  assert.equal(classifyPack('fabric', 10, 'mega'), 'mega');
});

test('激进内存分配：大整合包 + 充足内存拿到基础值上浮 25% 的堆，Xms=Xmx 预触', () => {
  const profile = resolveProfile({ allocation: 'aggressive' }, { packProfile: 'heavy', loader: 'fabric', modCount: 80 });
  const mem = planMemory({ probe: makeProbe(), java: makeJava({ major: 21 }), profile });
  assert.equal(mem.packClass, 'heavy');
  assert.equal(mem.desiredHeapMb, 10240);
  assert.equal(mem.heapMb, 10240);
  assert.equal(mem.minHeapMb, 10240);
  assert.equal(mem.directMemoryMb, 1280);
  assert.equal(mem.metaspaceMb, 1536);
  assert.equal(mem.codeCacheMb, 384);
  assert.equal(mem.threadStackKb, 2048);
  assert.equal(mem.availableAfterHeapMb, 24000 - 10240 - (1280 + 1536 + 384 + 256));
  assert.equal(mem.warnings.length, 0);
  assert.match(mem.notes[0] ?? '', /整合包等级 heavy/);
});

test('内存紧张时自动收敛到安全预算并警告，而不是把系统挤爆', () => {
  const profile = resolveProfile({ allocation: 'aggressive' }, { packProfile: 'mega', loader: 'fabric', modCount: 500 });
  const mem = planMemory({ probe: makeProbe({ availableRamMb: 8192 }), java: makeJava({ major: 21 }), profile });
  assert.ok(mem.heapMb < mem.desiredHeapMb, '应低于期望的 20480 MB');
  assert.equal(mem.heapMb, mem.capMb);
  assert.equal(mem.heapMb % 256, 0);
  assert.ok(mem.heapMb + mem.directMemoryMb + mem.metaspaceMb + mem.codeCacheMb <= 8192, '堆 + 非堆开销不应超过当前可用内存');
  assert.ok(mem.warnings.some((w) => w.includes('安全预算')));
});

test('manual 模式：尊重用户设置但保留硬上限并警告', () => {
  const profile = resolveProfile({ memory: { mode: 'manual', maxMb: 20000 } });
  const mem = planMemory({ probe: makeProbe(), java: makeJava({ major: 21 }), profile });
  assert.equal(mem.heapMb, 20000);
  assert.ok(mem.warnings.some((w) => w.includes('高于当前可用内存的安全预算')));

  const tight = planMemory({ probe: makeProbe({ totalRamMb: 16384, availableRamMb: 12000 }), java: makeJava({ major: 21 }), profile });
  assert.equal(tight.heapMb, 15360, '系统硬上限 = 总内存 - 1024 MB');
  assert.ok(tight.warnings.some((w) => w.includes('超过系统硬上限')));
});

test('manual 模式缺少 maxMb 时回退自动并警告；32 位 Java 堆被钳制到 1280 MB', () => {
  const profile = resolveProfile({ memory: { mode: 'manual' } });
  const mem = planMemory({ probe: makeProbe(), java: makeJava({ major: 21 }), profile });
  assert.ok(mem.heapMb >= 2048);
  assert.ok(mem.warnings.some((w) => w.includes('回退为自动分配')));

  const java32 = makeJava({ major: 8, is64Bit: false, capabilities: { compressedOops: false, zgc: false, generationalZgc: false } });
  const mem32 = planMemory({ probe: makeProbe(), java: java32, profile: resolveProfile({ memory: { mode: 'manual', maxMb: 4096 } }) });
  assert.equal(mem32.heapMb, 1280);
  assert.equal(mem32.hardCapMb, 1280);
  assert.ok(mem32.warnings.some((w) => w.includes('32 位 Java')));
});

test('vanilla 与保守模式：不盲目上浮，Xms 可低于 Xmx', () => {
  const vanilla = planMemory({ probe: makeProbe(), java: makeJava({ major: 21 }), profile: resolveProfile({ allocation: 'aggressive' }) });
  assert.equal(vanilla.packClass, 'vanilla');
  assert.equal(vanilla.heapMb, 2560, '2048 * 1.25');
  assert.equal(vanilla.minHeapMb, 2560);
  assert.equal(vanilla.codeCacheMb, 256);
  assert.equal(vanilla.threadStackKb, 1024);

  const conservative = planMemory({
    probe: makeProbe(),
    java: makeJava({ major: 21 }),
    profile: resolveProfile({ allocation: 'conservative', pretouch: false }),
  });
  assert.equal(conservative.heapMb, 1536);
  assert.equal(conservative.minHeapMb, 1024);
});

test('packClass 提示优先于 modCount 推导', () => {
  const mem = planMemory({
    probe: makeProbe(),
    java: makeJava({ major: 21 }),
    profile: resolveProfile({ packProfile: 'insane', loader: 'forge', modCount: 5 }),
  });
  assert.equal(mem.packClass, 'insane');
  assert.equal(mem.metaspaceMb, 1536);
  assert.equal(mem.desiredHeapMb, 15360);
});

test('GC 自动选择矩阵：Java 21+ 分代 ZGC 仅在大堆时启用，其余 G1', () => {
  const java21 = makeJava({ major: 21 });
  const aggressive = resolveProfile({ allocation: 'aggressive' });

  const big = selectGc({ java: java21, profile: aggressive, heapMb: 8192 });
  assert.equal(big.gc, 'zgc');
  assert.equal(big.auto, true);
  assert.match(big.reason, /分代 ZGC/);

  const medium = selectGc({ java: java21, profile: aggressive, heapMb: 4096 });
  assert.equal(medium.gc, 'g1');

  const balanced = selectGc({ java: java21, profile: resolveProfile({ allocation: 'balanced' }), heapMb: 8192 });
  assert.equal(balanced.gc, 'zgc');
  const balancedSmall = selectGc({ java: java21, profile: resolveProfile({ allocation: 'balanced' }), heapMb: 6144 });
  assert.equal(balancedSmall.gc, 'g1');
  const conservative = selectGc({ java: java21, profile: resolveProfile({ allocation: 'conservative' }), heapMb: 16384 });
  assert.equal(conservative.gc, 'g1');

  // Java 17 没有分代 ZGC：哪怕堆 24 GB 也不走 ZGC；不含 Shenandoah 时走 G1
  const java17NoShen = makeJava({ major: 17, capabilities: { shenandoah: false } });
  assert.equal(selectGc({ java: java17NoShen, profile: aggressive, heapMb: 24576 }).gc, 'g1');
  const java17 = makeJava({ major: 17, capabilities: { shenandoah: true } });
  assert.equal(selectGc({ java: java17NoShen, profile: aggressive, heapMb: 16384 }).gc, 'g1');
  // Java 17 + Shenandoah + ≥16 GB 激进模式：Shenandoah
  assert.equal(selectGc({ java: java17, profile: aggressive, heapMb: 16384 }).gc, 'shenandoah');
  // 老 Java 8
  assert.equal(selectGc({ java: makeJava({ major: 8 }), profile: aggressive, heapMb: 8192 }).gc, 'g1');
});

test('GC 显式指定：不支持的收集器回退并警告', () => {
  const java17NoShen = makeJava({ major: 17, capabilities: { shenandoah: false } });
  const reqShen = selectGc({ java: java17NoShen, profile: resolveProfile({ gc: 'shenandoah' }), heapMb: 8192 });
  assert.equal(reqShen.gc, 'g1');
  assert.ok(reqShen.warnings.some((w) => w.includes('Shenandoah')));

  const java8 = makeJava({ major: 8 });
  const reqZgc = selectGc({ java: java8, profile: resolveProfile({ gc: 'zgc' }), heapMb: 8192 });
  assert.equal(reqZgc.gc, 'g1');
  assert.ok(reqZgc.warnings.some((w) => w.includes('ZGC')));

  assert.equal(gcDisplayName('zgc'), 'ZGC');
  assert.equal(gcDisplayName('g1'), 'G1GC');
});

test('planTuning 总控：组合内存、GC、flags 与可解释性', () => {
  const probe = makeProbe();
  const java = makeJava({ major: 21 });
  const profile = resolveProfile({ allocation: 'aggressive' }, { packProfile: 'heavy', loader: 'fabric', modCount: 120 });
  const cdsFile = cdsArchivePath('C:/QCLData', '1.21.1-fabric', 21, 'fabric');
  assert.equal(cdsFile, 'C:\\QCLData\\cds\\1.21.1-fabric-fabric-java21.jsa');
  assert.equal(cdsArchivePath('C:/QCLData', 'weird/name:with*chars', 17), 'C:\\QCLData\\cds\\weird_name_with_chars-vanilla-java17.jsa');

  const plan = planTuning({ probe, java, profile, versionId: '1.21.1-fabric', cdsArchiveFile: cdsFile });
  assert.equal(plan.heapMb, 10240);
  assert.equal(plan.gcKind, 'zgc');
  assert.equal(plan.versionId, '1.21.1-fabric');
  assert.ok(plan.flags.flags.includes('-Xmx10240m'));
  assert.ok(plan.flags.flags.includes('-Xms10240m'));
  assert.ok(plan.flags.flags.includes('-XX:+UseZGC'));
  assert.ok(plan.flags.flags.includes(`-XX:SharedArchiveFile=${cdsFile}`));
  assert.ok(plan.flags.flags.includes('-XX:+AutoCreateSharedArchive'));
  assert.equal(plan.warnings.some((w) => w.includes('CDS 已启用但未提供归档路径')), false);
  assert.ok(plan.rationale.some((r) => r.category === 'gc' && r.reason.includes('ZGC')));
  assert.ok(plan.rationale.some((r) => r.category === 'memory' && r.reason.includes('激进分配')));
  assert.equal(plan.javaPath, java.path);
});
