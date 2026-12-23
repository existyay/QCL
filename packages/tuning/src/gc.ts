import type { GcKind, JavaInfo, PackClass, ResolvedProfile } from './model';

export interface GcSelection {
  gc: GcKind;
  requested: GcKind | 'auto';
  auto: boolean;
  reason: string;
  warnings: string[];
}

const GC_NAMES: Record<GcKind, string> = {
  g1: 'G1GC',
  zgc: 'ZGC',
  shenandoah: 'Shenandoah',
  parallel: 'ParallelGC',
  serial: 'SerialGC',
};

export function gcDisplayName(kind: GcKind): string {
  return GC_NAMES[kind];
}

export function isGcSupported(gc: GcKind, java: JavaInfo): boolean {
  switch (gc) {
    case 'g1':
      return java.major >= 8;
    case 'parallel':
    case 'serial':
      return true;
    case 'zgc':
      return java.capabilities.zgc;
    case 'shenandoah':
      return java.capabilities.shenandoah;
  }
}

/** Java 21/22 的 ZGC 需要显式打开分代；Java 23+ 分代是默认且 -XX:+ZGenerational 已在 24 移除。 */
export function zgcNeedsGenerationalFlag(java: JavaInfo): boolean {
  return java.major >= 21 && java.major < 23;
}

/**
 * 自动 GC 策略：
 * - Java 21+（分代 ZGC）且堆 ≥ 6 GB（激进）/ 8 GB（均衡）：ZGC，暂停时间极低，大整合包不会出现 GC 停顿
 * - 否则 Java 17+ 且堆 ≥ 16 GB 且运行时支持 Shenandoah：Shenandoah（激进模式）
 * - 其余：G1（8+）或 Parallel（更老的 JVM）
 */
export function selectGc(input: { java: JavaInfo; profile: ResolvedProfile; heapMb: number; packClass?: PackClass }): GcSelection {
  const { java, profile, heapMb } = input;
  const warnings: string[] = [];
  const requested = profile.gc;

  if (requested !== 'auto') {
    if (isGcSupported(requested, java)) {
      return {
        gc: requested,
        requested,
        auto: false,
        reason: `按版本档案显式指定 ${gcDisplayName(requested)}（Java ${java.major}，堆 ${heapMb} MB）`,
        warnings,
      };
    }
    let unsupportedMsg: string;
    if (requested === 'zgc') {
      unsupportedMsg = `档案指定 ZGC，但当前 Java ${java.major}${java.is64Bit ? '' : '（32 位）'} 不支持；已回退 G1GC。ZGC 需要 Java 17+ 的 64 位 JVM。`;
    } else if (requested === 'shenandoah') {
      unsupportedMsg = `档案指定 Shenandoah，但当前 Java ${java.major}（${java.vendor}）不含该收集器；已回退 G1GC。请换用 Temurin/Zulu 等 OpenJDK 构建。`;
    } else {
      unsupportedMsg = `档案指定 ${gcDisplayName(requested)}，但当前 Java ${java.major} 不支持；已回退 G1GC。`;
    }
    warnings.push(unsupportedMsg);
    const fallback: GcKind = java.major >= 8 ? 'g1' : 'parallel';
    return { gc: fallback, requested, auto: false, reason: `请求的收集器不可用，回退到 ${gcDisplayName(fallback)}`, warnings };
  }

  const caps = java.capabilities;
  const aggressive = profile.allocation === 'aggressive';

  if (caps.generationalZgc && java.major >= 21) {
    let threshold: number;
    if (aggressive) {
      threshold = 6144;
    } else if (profile.allocation === 'balanced') {
      threshold = 8192;
    } else {
      threshold = Number.POSITIVE_INFINITY;
    }
    if (heapMb >= threshold) {
      return {
        gc: 'zgc',
        requested,
        auto: true,
        reason: `Java ${java.major} 支持分代 ZGC 且堆 ${heapMb} MB ≥ ${threshold === Number.POSITIVE_INFINITY ? '∞' : threshold} MB：自动选择 ZGC，GC 停顿压到亚毫秒级，避免大整合包的世界生成/区块加载卡顿。`,
        warnings,
      };
    }
  }
  if (caps.shenandoah && heapMb >= 16384 && aggressive) {
    return {
      gc: 'shenandoah',
      requested,
      auto: true,
      reason: `Java ${java.major} 含 Shenandoah 且堆 ${heapMb} MB：自动选择 Shenandoah 低停顿回收。`,
      warnings,
    };
  }
  if (java.major >= 8) {
    return {
      gc: 'g1',
      requested,
      auto: true,
      reason: `堆 ${heapMb} MB：自动选择精细调优的 G1GC（平衡吞吐与停顿；分代 ZGC 需要 Java 21+ 且堆 ≥ 6–8 GB）。`,
      warnings,
    };
  }
  return {
    gc: 'parallel',
    requested,
    auto: true,
    reason: `Java ${java.major} 过旧：使用 ParallelGC。`,
    warnings,
  };
}
