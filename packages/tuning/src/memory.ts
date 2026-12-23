import type { LoaderKind, PackClass, ResolvedProfile, SystemProbe, JavaInfo } from './model';

export const BASE_HEAP_MB: Record<PackClass, number> = {
  vanilla: 2048,
  light: 4096,
  heavy: 8192,
  insane: 12288,
  mega: 16384,
};

/** 自动分配的安全预算占“当前可用内存”的比例 */
const MODE_RATIO: Record<ResolvedProfile['allocation'], number> = {
  conservative: 0.65,
  balanced: 0.8,
  aggressive: 0.9,
};

/** 自动模式下堆上限：Minecraft 超过 24 GB 基本无收益，且远离 32 GB 压缩指针失效线 */
export const AUTO_HEAP_CAP_MB = 24576;

export function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}
export function floorTo(value: number, step: number): number {
  return Math.floor(value / step) * step;
}
export function ceilTo(value: number, step: number): number {
  return Math.ceil(value / step) * step;
}
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** 按加载器 + mod 数量将整合包分级（显式指定优先）。 */
export function classifyPack(loader: LoaderKind = 'vanilla', modCount = 0, explicit?: PackClass): PackClass {
  if (explicit) return explicit;
  if (loader === 'vanilla' && modCount <= 0) return 'vanilla';
  if (modCount <= 25) return 'light';
  if (modCount <= 100) return 'heavy';
  if (modCount <= 250) return 'insane';
  return 'mega';
}

export interface MemoryPlanInput {
  probe: SystemProbe;
  java: JavaInfo;
  profile: ResolvedProfile;
  loader?: LoaderKind;
  modCount?: number;
  packClass?: PackClass;
}

export interface MemoryPlan {
  packClass: PackClass;
  loader: LoaderKind;
  modCount: number;
  mode: ResolvedProfile['allocation'];
  heapMb: number;
  minHeapMb: number;
  desiredHeapMb: number;
  capMb: number;
  hardCapMb: number;
  budgetMb: number;
  directMemoryMb: number;
  metaspaceMb: number;
  initialMetaspaceMb: number;
  codeCacheMb: number;
  threadStackKb: number;
  availableRamMb: number;
  totalRamMb: number;
  availableAfterHeapMb: number;
  warnings: string[];
  notes: string[];
}

/**
 * 内存分配器。核心原则：
 * 1. 激进但安全：按“当前可用内存”计算预算（不是总内存），给系统/核显/后台留出余量；
 * 2. 按整合包等级给基础堆，激进模式再上浮 25% 作为成长余量，但绝不超过安全上限；
 * 3. 显式 manual 模式允许超越安全预算，但给出明确警告并保留系统硬上限；
 * 4. 32 位 Java / ≥32 GB 堆等退化点自动钳制并警告。
 */
export function planMemory(input: MemoryPlanInput): MemoryPlan {
  const { probe, java, profile } = input;
  const loader = input.loader ?? profile.loader ?? 'vanilla';
  const modCount = Math.max(0, input.modCount ?? profile.modCount ?? 0);
  const packClass = classifyPack(loader, modCount, input.packClass ?? profile.packProfile);
  const mode = profile.allocation;
  const modeText = mode === 'aggressive' ? '激进' : mode === 'conservative' ? '保守' : '均衡';
  const modded = loader !== 'vanilla' || modCount > 0 || packClass !== 'vanilla';
  const warnings: string[] = [];
  const notes: string[] = [];

  const totalRamMb = Math.max(1024, probe.totalRamMb);
  const availableRamMb = clamp(probe.availableRamMb, 512, totalRamMb);
  const baseHeap = BASE_HEAP_MB[packClass];
  let factor = 1;
  if (mode === 'aggressive') factor = 1.25;
  else if (mode === 'conservative') factor = 0.75;
  const desiredHeapMb = ceilTo(baseHeap * factor, 256);

  // ZGC 并发回收需要额外余量；与选择逻辑保持同向（显式 zgc，或 21+ 默认可能选择 ZGC）
  const zgcLikely =
    profile.gc === 'zgc' ||
    (profile.gc === 'auto' && java.is64Bit && java.major >= 21 && mode !== 'conservative' && java.capabilities.generationalZgc);
  let budgetMb = Math.min(availableRamMb * MODE_RATIO[mode], totalRamMb * 0.88);
  if (zgcLikely) budgetMb *= 0.92;
  const nativeReserve = modded ? 3072 : 1536;
  let capMb = floorTo(Math.max(512, budgetMb - nativeReserve), 256);
  capMb = Math.min(capMb, AUTO_HEAP_CAP_MB);

  const hardCapMb = java.is64Bit ? Math.max(512, totalRamMb - 1024) : 1280;
  if (!java.is64Bit) {
    capMb = Math.min(capMb, hardCapMb);
    warnings.push('检测到 32 位 Java：堆上限被钳制到 1280 MB。32 位 JVM 无法使用大堆，建议安装 64 位 Java。');
  }

  let heapMb: number;
  if (profile.memory.mode === 'manual' && typeof profile.memory.maxMb === 'number' && Number.isFinite(profile.memory.maxMb)) {
    const requested = Math.round(profile.memory.maxMb);
    heapMb = clamp(requested, 512, hardCapMb);
    if (requested > hardCapMb) {
      warnings.push(`请求的堆 ${requested} MB 超过系统硬上限 ${hardCapMb} MB（为系统保留 1 GB），已钳制为 ${hardCapMb} MB。`);
    }
    if (heapMb > capMb) {
      warnings.push(`manual 模式：堆 ${heapMb} MB 高于当前可用内存的安全预算 ${capMb} MB（当前可用 ${availableRamMb} MB），可能引起系统换页与卡顿。`);
    }
  } else {
    if (profile.memory.mode === 'manual') {
      warnings.push('memory.mode 为 manual 但未提供有效的 maxMb，已回退为自动分配。');
    }
    heapMb = clamp(Math.min(desiredHeapMb, capMb), 512, capMb);
    if (desiredHeapMb > capMb) {
      warnings.push(
        `当前可用内存 ${availableRamMb} MB，${modeText}模式安全预算上限为 ${capMb} MB；堆已从期望的 ${desiredHeapMb} MB 调整为 ${heapMb} MB。关闭占用内存的程序可提高上限。`,
      );
    }
  }
  if (heapMb >= 32768) {
    warnings.push('堆 ≥ 32 GB：JVM 将关闭压缩指针（Compressed Oops），引用占用翻倍，通常反而降低性能。不建议为 Minecraft 分配超过 24–28 GB。');
  }
  if (heapMb > 24576 && heapMb < 32768) {
    notes.push('堆超过 24 GB：已接近压缩指针上限，Minecraft 的收益通常不再增长。');
  }

  // Xms：激进的 AlwaysPreTouch 需要 Xms=Xmx 才能把页面一次性预触；保守模式且关闭 pretouch 时允许堆按需增长
  let minHeapMb: number;
  if (typeof profile.memory.minMb === 'number' && Number.isFinite(profile.memory.minMb)) {
    minHeapMb = clamp(Math.round(profile.memory.minMb), 128, heapMb);
  } else if (profile.pretouch || mode !== 'conservative') {
    minHeapMb = heapMb;
  } else {
    minHeapMb = Math.min(heapMb, Math.max(1024, floorTo(heapMb * 0.5, 256)));
  }

  let directMemoryMb: number;
  if (typeof profile.directMemoryMb === 'number' && Number.isFinite(profile.directMemoryMb)) {
    directMemoryMb = clamp(Math.round(profile.directMemoryMb), 256, 8192);
  } else {
    directMemoryMb = clamp(ceilTo(heapMb * 0.12, 64), 512, 4096);
  }

  let metaspaceMb = 1024;
  if (packClass === 'vanilla') metaspaceMb = 512;
  else if (packClass === 'heavy' || packClass === 'insane' || packClass === 'mega') metaspaceMb = 1536;
  const initialMetaspaceMb = modded ? 384 : 256;

  let codeCacheMb: number;
  if (typeof profile.codeCacheMb === 'number' && Number.isFinite(profile.codeCacheMb)) {
    codeCacheMb = clamp(Math.round(profile.codeCacheMb), 64, 2048);
  } else if (packClass === 'insane' || packClass === 'mega') {
    codeCacheMb = 512;
  } else if (packClass === 'heavy' || packClass === 'light') {
    codeCacheMb = 384;
  } else {
    codeCacheMb = 256;
  }

  const threadStackKb = modded ? 2048 : 1024;
  const availableAfterHeapMb = Math.max(0, availableRamMb - heapMb - (directMemoryMb + metaspaceMb + codeCacheMb + 256));
  if (availableAfterHeapMb < 512) {
    warnings.push(
      `分配后系统可用余量仅 ${availableAfterHeapMb} MB（堆 ${heapMb} MB + 非堆上限）：已接近当前可用内存，建议关闭后台程序或手动降低堆上限，避免系统换页。`,
    );
  }

  notes.push(
    `${modeText}分配：整合包等级 ${packClass}（${loader}${modCount > 0 ? `，${modCount} 个 mod` : ''}），基础 ${baseHeap} MB → 期望 ${desiredHeapMb} MB，可用 ${availableRamMb} MB / 总 ${totalRamMb} MB，安全上限 ${java.is64Bit ? capMb : Math.min(capMb, 1280)} MB，最终堆 ${heapMb} MB。`,
  );

  return {
    packClass,
    loader,
    modCount,
    mode,
    heapMb,
    minHeapMb,
    desiredHeapMb,
    capMb,
    hardCapMb,
    budgetMb: Math.round(budgetMb),
    directMemoryMb,
    metaspaceMb,
    initialMetaspaceMb,
    codeCacheMb,
    threadStackKb,
    availableRamMb,
    totalRamMb,
    availableAfterHeapMb,
    warnings,
    notes,
  };
}
