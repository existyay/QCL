import type { GcKind, JavaInfo, ResolvedProfile, SystemProbe } from './model';
import type { MemoryPlan } from './memory';
import { clamp, floorTo } from './memory';

export type FlagCategory = 'memory' | 'gc' | 'jit' | 'cds' | 'hugepages' | 'cpu' | 'misc' | 'extra' | 'override';

export interface Rationale {
  category: FlagCategory;
  flag?: string;
  reason: string;
}

export interface Flagset {
  flags: string[];
  rationale: Rationale[];
  warnings: string[];
}

export interface BuildFlagsInput {
  probe: SystemProbe;
  java: JavaInfo;
  profile: ResolvedProfile;
  memory: MemoryPlan;
  gc: GcKind;
  cdsArchiveFile?: string;
  cdsArchiveExists?: boolean;
}

function g1RegionSizeMb(heapMb: number): number {
  // G1 推荐大约 2048 个 region；取最接近的 2 的幂并限制在 1..32 MB
  const raw = clamp(heapMb / 2048, 1, 32);
  return 2 ** Math.round(Math.log2(raw));
}

export function extractExtraJvmArgs(profile: ResolvedProfile, baseFlags: string[]): string[] {
  const out: string[] = [];
  for (const raw of profile.extraJvmArgs) {
    const arg = raw.trim();
    if (!arg || baseFlags.includes(arg) || out.includes(arg)) continue;
    out.push(arg);
  }
  return out;
}

/**
 * 根据调优计划生成最终 JVM 参数（不含版本 JSON 参数、不含主类/游戏参数）。
 * 所有 flag 与版本/供应商能力匹配，并附带可解释的 rationale。
 */
export function buildTuningFlags(input: BuildFlagsInput): Flagset {
  const { probe, java, profile, memory, gc } = input;
  const flags: string[] = [];
  const rationale: Rationale[] = [];
  const warnings: string[] = [];
  const add = (flag: string, category: FlagCategory, reason: string): void => {
    if (flags.includes(flag)) return;
    flags.push(flag);
    rationale.push({ category, flag, reason });
  };
  const addRaw = (flag: string, category: FlagCategory, reason: string): void => {
    flags.push(flag);
    rationale.push({ category, flag, reason });
  };

  const override = (profile.jvmArgsOverride ?? []).map((a) => a.trim()).filter((a) => a.length > 0);
  if (override.length > 0) {
    return {
      flags: override,
      rationale: [{ category: 'override', reason: '版本档案启用了 jvmArgsOverride：完全接管调优参数，不生成任何内置调优 flag。' }],
      warnings,
    };
  }

  const modded = memory.packClass !== 'vanilla';

  // ---------- 内存 ----------
  add(`-Xms${memory.minHeapMb}m`, 'memory', `初始堆 = ${memory.minHeapMb} MB${profile.pretouch ? '（与 Xmx 相等，配合 AlwaysPreTouch 一次性预触物理页，避免游戏过程扩容卡顿）' : ''}`);
  add(`-Xmx${memory.heapMb}m`, 'memory', `最大堆 = ${memory.heapMb} MB（${memory.mode} 分配，期望 ${memory.desiredHeapMb} MB，安全上限 ${memory.capMb} MB）`);
  add(`-XX:MetaspaceSize=${memory.initialMetaspaceMb}m`, 'memory', '提高元空间初始阈值，减少启动期 Full GC 触发');
  add(`-XX:MaxMetaspaceSize=${memory.metaspaceMb}m`, 'memory', modded ? '模组加载器类数量庞大，预留充足元空间' : '限制元空间上限，防止非堆内存泄漏拖垮系统');
  add(`-XX:MaxDirectMemorySize=${memory.directMemoryMb}m`, 'memory', 'LWJGL/Netty/模组常用堆外直接缓冲，单独限额并预留足够空间');
  add(`-XX:ReservedCodeCacheSize=${memory.codeCacheMb}m`, 'memory', modded ? '大量模组生成的 JIT 代码更多，扩大代码缓存避免停止编译（code cache full）' : '略高于默认值的代码缓存，避免 JIT 代码缓存写满');
  add(`-Xss${memory.threadStackKb}k`, 'memory', modded ? '模组深层递归调用在 Windows 默认 1 MB 线程栈下易栈溢出，提升到 2 MB' : '线程栈 1 MB');
  if (profile.pretouch) {
    add('-XX:+AlwaysPreTouch', 'memory', '启动时预触全部堆页，用启动时间换运行期零缺页、零扩容抖动');
  }
  if (java.is64Bit) {
    if (memory.heapMb < 32768) {
      add('-XX:+UseCompressedOops', 'memory', '堆 < 32 GB：显式启用压缩对象指针，减少对象引用内存占用，提升缓存命中率');
    } else {
      add('-XX:-UseCompressedOops', 'memory', '堆 ≥ 32 GB：压缩指针不可用，显式关闭以保持行为可预期');
    }
  }
  add('-XX:+PerfDisableSharedMem', 'misc', '关闭 hsperfdata 的 mmap 写入，避免 GC 期间统计文件 IO 造成额外停顿');
  add('-Dfile.encoding=UTF-8', 'misc', '统一 JVM 默认字符集为 UTF-8，避免中文系统下配置文件/模组文本乱码');
  if (java.major >= 19) {
    add('-Dstdout.encoding=UTF-8', 'misc', '强制 stdout 使用 UTF-8，中文 Windows 下启动器日志不再乱码');
    add('-Dstderr.encoding=UTF-8', 'misc', '强制 stderr 使用 UTF-8，异常堆栈可读');
  }

  // ---------- GC ----------
  const usableCores = Math.max(1, Math.min(probe.physicalCores, probe.logicalCores));
  const parallelGcThreads = clamp(profile.cpu.gcThreads ?? clamp(usableCores, 1, 16), 1, Math.max(1, probe.logicalCores));
  const concGcThreads = clamp(Math.max(1, Math.floor((parallelGcThreads + 3) / 4)), 1, parallelGcThreads);

  if (gc === 'g1') {
    add('-XX:+UnlockExperimentalVMOptions', 'gc', '启用 G1 的自适应新生代/混合回收高级参数（G1NewSizePercent 等）');
    add('-XX:+UseG1GC', 'gc', `使用 G1GC，堆 ${memory.heapMb} MB`);
    add('-XX:+ParallelRefProcEnabled', 'gc', '并行处理弱引用/软引用（模组环境引用清理更高效）');
    add(`-XX:MaxGCPauseMillis=${profile.allocation === 'aggressive' ? 130 : 200}`, 'gc', profile.allocation === 'aggressive' ? '激进模式收紧 GC 目标停顿到 130 ms' : 'GC 目标停顿 200 ms');
    add('-XX:+DisableExplicitGC', 'gc', '忽略模组代码里 System.gc() 引发的全局 Full GC 抖动');
    add('-XX:G1NewSizePercent=30', 'gc', '给新生代至少 30% 的堆，降低大对象分配时的回收频率');
    add('-XX:G1MaxNewSizePercent=40', 'gc', '新生代上限 40%，避免只增不减耗尽老年代空间');
    add(`-XX:G1HeapRegionSize=${g1RegionSizeMb(memory.heapMb)}m`, 'gc', `按堆大小的 1/2048 取 2 的幂设置 region（${memory.heapMb} MB 堆）`);
    add('-XX:G1ReservePercent=15', 'gc', '预留 15% 空余空间，降低晋升失败（to-space overflow）风险');
    add('-XX:G1HeapWastePercent=5', 'gc', '提高可容忍的垃圾占比阈值，减少无谓的混合回收');
    add('-XX:G1MixedGCCountTarget=4', 'gc', '把混合回收分摊到更少的周期里，缩短单次停顿');
    add('-XX:InitiatingHeapOccupancyPercent=20', 'gc', '更早启动并发标记（默认 45% 才开始，大整合包容易来不及回收）');
    add('-XX:G1MixedGCLiveThresholdPercent=90', 'gc', '存活率 >90% 的旧区不参与混合回收，把停顿预算用在有效回收上');
    add('-XX:G1RSetUpdatingPauseTimePercent=5', 'gc', '并发细化 RSet，缩短 GC 停顿');
    add('-XX:SurvivorRatio=32', 'gc', '缩小 Survivor 区，配合 MaxTenuringThreshold=1 缩短对象晋升路径');
    add('-XX:MaxTenuringThreshold=1', 'gc', '缩短对象在 Survivor 区的复制次数，降低年轻代拷贝成本');
    if (profile.stringDedup) {
      add('-XX:+UseStringDeduplication', 'gc', 'G1 字符串去重：模组/配置大量重复字符串时节省堆');
    }
    add(`-XX:ParallelGCThreads=${parallelGcThreads}`, 'gc', `STW 阶段并行 GC 线程 = ${parallelGcThreads}（物理核心 ${probe.physicalCores} / 逻辑核心 ${probe.logicalCores}）`);
    add(`-XX:ConcGCThreads=${concGcThreads}`, 'gc', `并发标记线程 = ${concGcThreads}，避免抢占游戏主线程 CPU`);
  } else if (gc === 'zgc') {
    if (java.major >= 21 && java.major < 23) {
      add('-XX:+UnlockExperimentalVMOptions', 'gc', 'JDK 21/22 的分代 ZGC 需要实验选项开关（无副作用）');
      add('-XX:+ZGenerational', 'gc', 'JDK 21/22 显式启用分代 ZGC（暂停时间亚毫秒级）');
    }
    add('-XX:+UseZGC', 'gc', '使用分代 ZGC（Java 21+），大整合包加载/世界生成时保持亚毫秒级停顿');
    const softMax = Math.max(512, floorTo(memory.heapMb - clamp(memory.heapMb * 0.12, 512, 4096), 256));
    add(`-XX:SoftMaxHeapSize=${softMax}m`, 'gc', `软上限 ${softMax} MB：让 ZGC 在接近硬上限前提前并发回收，避免分配失败后停顿`);
    add(`-XX:ParallelGCThreads=${parallelGcThreads}`, 'gc', `STW 并行线程 = ${parallelGcThreads}`);
    add(`-XX:ConcGCThreads=${concGcThreads}`, 'gc', `ZGC 并发线程 = ${concGcThreads}`);
  } else if (gc === 'shenandoah') {
    if (java.major < 15) add('-XX:+UnlockExperimentalVMOptions', 'gc', `Java ${java.major} 的 Shenandoah 需要实验选项`);
    add('-XX:+UseShenandoahGC', 'gc', `使用 ShenandoahGC（Java ${java.major}，低暂停回收）`);
    add(`-XX:ParallelGCThreads=${parallelGcThreads}`, 'gc', `STW 并行线程 = ${parallelGcThreads}`);
    add(`-XX:ConcGCThreads=${concGcThreads}`, 'gc', `并发线程 = ${concGcThreads}`);
  } else if (gc === 'parallel') {
    add('-XX:+UseParallelGC', 'gc', '使用 ParallelGC（低开销，适合较小堆或较老 Java）');
    add(`-XX:ParallelGCThreads=${parallelGcThreads}`, 'gc', `并行 GC 线程 = ${parallelGcThreads}`);
  } else {
    add('-XX:+UseSerialGC', 'gc', '使用 SerialGC（单线程、最小内存开销）');
  }

  // ---------- JIT ----------
  if (java.major >= 8) {
    if (java.is64Bit) add('-XX:+TieredCompilation', 'jit', '保持分层编译（C1 快速启动 + C2 峰值性能）');
    const compilerThreads = clamp(
      profile.jit.compilerThreads ?? profile.cpu.compilerThreads ?? Math.ceil(probe.logicalCores / 2) + 1,
      2,
      16,
    );
    add(`-XX:CICompilerCount=${compilerThreads}`, 'jit', `JIT 编译线程 = ${compilerThreads}（逻辑核心 ${probe.logicalCores}）：模组热方法较多时避免编译排队`);
  }
  if (typeof profile.jit.compileThresholdScaling === 'number' && Number.isFinite(profile.jit.compileThresholdScaling)) {
    const scaling = profile.jit.compileThresholdScaling;
    if (scaling >= 0.1 && scaling <= 10) {
      add(`-XX:CompileThresholdScaling=${scaling}`, 'jit', `编译阈值缩放 ${scaling}（<1 更早编译，代价是启动期 CPU 更忙）`);
    } else {
      warnings.push(`CompileThresholdScaling=${scaling} 超出允许范围 0.1–10，已忽略。`);
    }
  }

  // ---------- CDS / AppCDS ----------
  const cdsMode = profile.cds.mode;
  const archive = profile.cds.archivePath ?? input.cdsArchiveFile;
  if (cdsMode !== 'off') {
    if (!archive) {
      warnings.push('CDS 已启用但未提供归档路径（cds.archivePath 或 cdsArchiveFile），本次跳过 CDS。');
    } else if (!java.capabilities.cdsDynamic) {
      warnings.push(`Java ${java.major} 不支持动态 CDS（需要 Java 13+），已跳过 CDS 优化。`);
    } else if (java.capabilities.autoCreateSharedArchive) {
      if (cdsMode === 'use') {
        if (input.cdsArchiveExists === false) {
          warnings.push(`CDS 归档不存在（${archive}），use 模式跳过本次 CDS；首次可设为 auto 或 create 生成归档。`);
        } else {
          add(`-XX:SharedArchiveFile=${archive}`, 'cds', '使用已有 AppCDS 动态归档映射类的元数据，缩短启动并省内存');
          add('-Xshare:auto', 'cds', '归档无效时自动回退普通模式，不影响启动');
        }
      } else {
        add('-XX:+AutoCreateSharedArchive', 'cds', 'Java 19+ 自动创建/复用 AppCDS 动态归档（首次启动结束时生成，之后自动更新）');
        add(`-XX:SharedArchiveFile=${archive}`, 'cds', `CDS 归档路径：${archive}`);
      }
    } else {
      // Java 13..18：没有 AutoCreateSharedArchive，需要两阶段
      if (cdsMode === 'create' || (cdsMode === 'auto' && input.cdsArchiveExists !== true)) {
        add(`-XX:ArchiveClassesAtExit=${archive}`, 'cds', '本次启动结束时生成 AppCDS 动态归档（下次启动自动复用）');
      } else if (input.cdsArchiveExists === false) {
        warnings.push(`CDS 归档不存在（${archive}），${cdsMode} 模式跳过本次 CDS；可先设为 auto/create 生成。`);
      } else {
        add(`-XX:SharedArchiveFile=${archive}`, 'cds', '使用已有 AppCDS 动态归档，缩短启动并减少类元数据内存');
        add('-Xshare:auto', 'cds', '归档无效时自动回退普通模式');
      }
    }
  }

  // ---------- 大页 ----------
  if (profile.hugePages === 'transparent') {
    if (probe.os === 'linux') {
      add('-XX:+UseTransparentHugePages', 'hugepages', 'Linux 透明大页（THP）降低 TLB miss，提升大堆随机访问性能');
      if (!profile.pretouch) warnings.push('透明大页建议配合 AlwaysPreTouch（pretouch=true）使用，否则运行时缺页收益有限。');
    } else {
      warnings.push('UseTransparentHugePages 仅 Linux 支持，当前平台已忽略该选项。');
    }
  } else if (profile.hugePages === 'explicit') {
    add('-XX:+UseLargePages', 'hugepages', '显式大页（需要 OS 预配置 hugetlbfs 或 Windows SeLockMemoryPrivilege）');
    warnings.push('显式大页依赖操作系统预分配；未配置时 JVM 只能回退普通页并输出警告。');
  }

  // ---------- 用户附加参数 ----------
  for (const arg of extractExtraJvmArgs(profile, flags)) {
    addRaw(arg, 'extra', '用户附加 JVM 参数（extraJvmArgs）');
  }

  return { flags, rationale, warnings };
}
