export type AllocationMode = 'conservative' | 'balanced' | 'aggressive';
export type GcKind = 'g1' | 'zgc' | 'shenandoah' | 'parallel' | 'serial';
export type CdsMode = 'auto' | 'off' | 'use' | 'create';
export type HugePagesMode = 'off' | 'transparent' | 'explicit';
export type PackClass = 'vanilla' | 'light' | 'heavy' | 'insane' | 'mega';
export type LoaderKind = 'vanilla' | 'fabric' | 'quilt' | 'forge' | 'neoforge' | 'unknown';
export type CpuPriority = 'normal' | 'aboveNormal' | 'high';
export type OsName = 'windows' | 'osx' | 'linux';

export interface CpuProfile {
  /** "0-3,6" 核心列表，或 "0x3F" 16 进制位掩码；留空为不限制 */
  affinity?: string;
  priority?: CpuPriority;
  gcThreads?: number;
  compilerThreads?: number;
}

export interface JitProfile {
  /** 越低越早触发 JIT 编译（默认由 JVM 决定 = 1.0） */
  compileThresholdScaling?: number;
  compilerThreads?: number;
}

export interface CdsProfile {
  mode?: CdsMode;
  archivePath?: string;
}

export interface MemoryProfile {
  mode?: 'auto' | 'manual';
  maxMb?: number;
  minMb?: number;
}

export interface GameProfile {
  width?: number;
  height?: number;
  fullscreen?: boolean;
  extraArgs?: string[];
  env?: Record<string, string>;
}

/**
 * 单个版本（或全局默认）的启动调优档案。所有字段可选；多层档案通过 resolveProfile 合并。
 */
export interface LaunchProfile {
  label?: string;
  allocation?: AllocationMode;
  memory?: MemoryProfile;
  gc?: GcKind | 'auto';
  cpu?: CpuProfile;
  jit?: JitProfile;
  cds?: CdsProfile;
  pretouch?: boolean;
  stringDedup?: boolean;
  hugePages?: HugePagesMode;
  directMemoryMb?: number | 'auto';
  codeCacheMb?: number | 'auto';
  extraJvmArgs?: string[];
  /** 完全接管调优参数：非空时忽略生成的所有调优参数，仅使用这些参数（内存/GC 冲突参数仍从版本 JSON 剥离） */
  jvmArgsOverride?: string[];
  game?: GameProfile;
  javaPath?: string;
  /** 由扫描/整合包分析得到的提示，也可手工指定 */
  packProfile?: PackClass;
  modCount?: number;
  loader?: LoaderKind;
}

export interface ResolvedProfile {
  label?: string;
  allocation: AllocationMode;
  memory: { mode: 'auto' | 'manual'; maxMb?: number; minMb?: number };
  gc: GcKind | 'auto';
  cpu: { affinity?: string; priority: CpuPriority; gcThreads?: number; compilerThreads?: number };
  jit: { compileThresholdScaling?: number; compilerThreads?: number };
  cds: { mode: CdsMode; archivePath?: string };
  pretouch: boolean;
  stringDedup: boolean;
  hugePages: HugePagesMode;
  directMemoryMb: number | 'auto';
  codeCacheMb: number | 'auto';
  extraJvmArgs: string[];
  jvmArgsOverride?: string[];
  game: { width?: number; height?: number; fullscreen: boolean; extraArgs: string[]; env: Record<string, string> };
  javaPath?: string;
  packProfile?: PackClass;
  modCount?: number;
  loader?: LoaderKind;
}

export const DEFAULT_PROFILE: ResolvedProfile = {
  allocation: 'aggressive',
  memory: { mode: 'auto' },
  gc: 'auto',
  cpu: { priority: 'normal' },
  jit: {},
  cds: { mode: 'auto' },
  pretouch: true,
  stringDedup: true,
  hugePages: 'off',
  directMemoryMb: 'auto',
  codeCacheMb: 'auto',
  extraJvmArgs: [],
  game: { fullscreen: false, extraArgs: [], env: {} },
};

export function resolveProfile(...layers: Array<LaunchProfile | undefined>): ResolvedProfile {
  const out: ResolvedProfile = {
    ...DEFAULT_PROFILE,
    memory: { ...DEFAULT_PROFILE.memory },
    cpu: { ...DEFAULT_PROFILE.cpu },
    jit: { ...DEFAULT_PROFILE.jit },
    cds: { ...DEFAULT_PROFILE.cds },
    extraJvmArgs: [...DEFAULT_PROFILE.extraJvmArgs],
    game: { ...DEFAULT_PROFILE.game, extraArgs: [], env: {} },
  };

  for (const layer of layers) {
    if (!layer) continue;
    if (layer.label !== undefined) out.label = layer.label;
    if (layer.allocation !== undefined) out.allocation = layer.allocation;
    if (layer.gc !== undefined) out.gc = layer.gc;
    if (layer.pretouch !== undefined) out.pretouch = layer.pretouch;
    if (layer.stringDedup !== undefined) out.stringDedup = layer.stringDedup;
    if (layer.hugePages !== undefined) out.hugePages = layer.hugePages;
    if (layer.directMemoryMb !== undefined) out.directMemoryMb = layer.directMemoryMb;
    if (layer.codeCacheMb !== undefined) out.codeCacheMb = layer.codeCacheMb;
    if (layer.javaPath !== undefined) out.javaPath = layer.javaPath;
    if (layer.packProfile !== undefined) out.packProfile = layer.packProfile;
    if (layer.modCount !== undefined) out.modCount = layer.modCount;
    if (layer.loader !== undefined) out.loader = layer.loader;
    if (layer.memory) out.memory = { ...out.memory, ...layer.memory };
    if (layer.cpu) out.cpu = { ...out.cpu, ...layer.cpu };
    if (layer.jit) out.jit = { ...out.jit, ...layer.jit };
    if (layer.cds) out.cds = { ...out.cds, ...layer.cds };
    if (layer.game) {
      out.game = {
        ...out.game,
        ...layer.game,
        extraArgs: layer.game.extraArgs ? [...layer.game.extraArgs] : out.game.extraArgs,
        env: { ...out.game.env, ...(layer.game.env ?? {}) },
      };
    }
    if (layer.extraJvmArgs !== undefined) out.extraJvmArgs = [...layer.extraJvmArgs];
    if (layer.jvmArgsOverride !== undefined) out.jvmArgsOverride = [...layer.jvmArgsOverride];
  }
  return out;
}

/** 容错解析 JSON 文本为档案（损坏或非对象时返回空档案，不抛出） */
export function parseProfileJson(text: string | undefined): LaunchProfile {
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as LaunchProfile;
  } catch {
    return {};
  }
}

export interface SystemProbe {
  platform: NodeJS.Platform;
  os: OsName;
  osVersion: string;
  arch: string;
  is64Bit: boolean;
  cpuModel: string;
  physicalCores: number;
  logicalCores: number;
  totalRamMb: number;
  availableRamMb: number;
}

export interface JavaCapabilities {
  /** Java 17+ 64 位支持 ZGC */
  zgc: boolean;
  /** Java 21+ 分代 ZGC（21/22 需 -XX:+ZGenerational，23+ 默认分代） */
  generationalZgc: boolean;
  /** 运行时确实包含 Shenandoah（Oracle JDK 不包含，OpenJDK 系包含） */
  shenandoah: boolean;
  /** Java 13+ 动态 CDS */
  cdsDynamic: boolean;
  /** Java 19+ -XX:+AutoCreateSharedArchive */
  autoCreateSharedArchive: boolean;
  compressedOops: boolean;
  stringDedup: boolean;
}

export interface JavaInfo {
  path: string;
  major: number;
  fullVersion: string;
  vendor: string;
  is64Bit: boolean;
  arch: string;
  capabilities: JavaCapabilities;
}
