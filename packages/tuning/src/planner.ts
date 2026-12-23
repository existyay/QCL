import path from 'node:path';
import type { GcKind, JavaInfo, LaunchProfile, LoaderKind, PackClass, ResolvedProfile, SystemProbe } from './model';
import { planMemory } from './memory';
import type { MemoryPlan, MemoryPlanInput } from './memory';
import { selectGc } from './gc';
import type { GcSelection } from './gc';
import { buildTuningFlags } from './flags';
import type { BuildFlagsInput, Flagset, Rationale } from './flags';

export interface PlanTuningInput {
  probe: SystemProbe;
  java: JavaInfo;
  profile: ResolvedProfile;
  loader?: LoaderKind;
  modCount?: number;
  packClass?: PackClass;
  versionId?: string;
  /** CDS 归档的绝对路径（不传则跳过 CDS 并给出警告） */
  cdsArchiveFile?: string;
  /** 归档当前是否已存在（Java 13–18 两阶段策略需要；Java 19+ 可省略） */
  cdsArchiveExists?: boolean;
}

export interface TuningPlan {
  versionId?: string;
  javaPath: string;
  javaMajor: number;
  javaVendor: string;
  packClass: PackClass;
  loader: LoaderKind;
  modCount: number;
  heapMb: number;
  minHeapMb: number;
  gcKind: GcKind;
  memory: MemoryPlan;
  gc: GcSelection;
  flags: Flagset;
  rationale: Rationale[];
  warnings: string[];
  cdsArchiveFile?: string;
  cpu: ResolvedProfile['cpu'];
}

/** CDS 归档默认位置：<dataDir>/cds/<version>-<loader>-java<major>.jsa */
export function cdsArchivePath(dataDir: string, versionId: string, javaMajor: number, loader: LoaderKind = 'vanilla'): string {
  const safe = versionId.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 64) || 'version';
  return path.join(dataDir, 'cds', `${safe}-${loader}-java${javaMajor}.jsa`);
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * 调优总控：内存分配 → GC 选择 → JVM flag 生成 + 可解释性/警告汇总。
 * 纯函数：调用方负责传入 probe、Java 信息与已合并的 ResolvedProfile。
 */
export function planTuning(input: PlanTuningInput): TuningPlan {
  const { probe, java, profile } = input;
  const memoryInput: MemoryPlanInput = { probe, java, profile };
  if (input.loader !== undefined) memoryInput.loader = input.loader;
  if (input.modCount !== undefined) memoryInput.modCount = input.modCount;
  if (input.packClass !== undefined) memoryInput.packClass = input.packClass;
  const memory = planMemory(memoryInput);
  const gc = selectGc({ java, profile, heapMb: memory.heapMb, packClass: memory.packClass });
  const flagInput: BuildFlagsInput = { probe, java, profile, memory, gc: gc.gc };
  if (input.cdsArchiveFile !== undefined) flagInput.cdsArchiveFile = input.cdsArchiveFile;
  if (input.cdsArchiveExists !== undefined) flagInput.cdsArchiveExists = input.cdsArchiveExists;
  const flags = buildTuningFlags(flagInput);
  const warnings = dedupeStrings([...memory.warnings, ...gc.warnings, ...flags.warnings]);
  const rationale: Rationale[] = [
    { category: 'memory', reason: memory.notes.join(' ') },
    { category: 'gc', reason: gc.reason },
    ...flags.rationale,
  ];
  const plan: TuningPlan = {
    javaPath: java.path,
    javaMajor: java.major,
    javaVendor: java.vendor,
    packClass: memory.packClass,
    loader: memory.loader,
    modCount: memory.modCount,
    heapMb: memory.heapMb,
    minHeapMb: memory.minHeapMb,
    gcKind: gc.gc,
    memory,
    gc,
    flags,
    rationale,
    warnings,
    cpu: profile.cpu,
  };
  if (input.versionId !== undefined) plan.versionId = input.versionId;
  if (input.cdsArchiveFile !== undefined) plan.cdsArchiveFile = input.cdsArchiveFile;
  return plan;
}

/** 供 UI/CLI 一键套用的快捷预设（覆盖内存分配策略、GC 与若干激进开关） */
export const QUICK_PRESETS: Record<'conservative' | 'balanced' | 'aggressive', LaunchProfile> = {
  conservative: {
    label: '保守：尽量少占资源',
    allocation: 'conservative',
    gc: 'g1',
    pretouch: false,
    stringDedup: false,
    cds: { mode: 'off' },
  },
  balanced: {
    label: '均衡：性能与资源占用兼顾',
    allocation: 'balanced',
    gc: 'auto',
    pretouch: true,
    stringDedup: true,
    cds: { mode: 'auto' },
  },
  aggressive: {
    label: '激进：榨干可用性能',
    allocation: 'aggressive',
    gc: 'auto',
    pretouch: true,
    stringDedup: true,
    cds: { mode: 'auto' },
  },
};
