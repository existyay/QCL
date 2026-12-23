import type { LaunchProfile, LoaderKind, PackClass } from '@qcl/tuning';
import { classifyPack } from '@qcl/tuning';
import type { ParsedPackBase } from './curseforge';
import { parseCurseForgeManifest } from './curseforge';
import { parseModrinthIndex } from './modrinth';

export interface PackAnalysis {
  format: ParsedPackBase['format'];
  name: string;
  minecraftVersion: string;
  loader: LoaderKind;
  loaderVersion?: string;
  fileCount: number;
  requiredFileCount: number;
  packClass: PackClass;
  /** 可直接保存到版本档案的推荐调优配置 */
  recommended: LaunchProfile;
}

export function detectPackFormat(raw: unknown): 'curseforge' | 'modrinth' | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.minecraft && Array.isArray(obj.files)) return 'curseforge';
  if (obj.dependencies && Array.isArray(obj.files)) return 'modrinth';
  return undefined;
}

export function parsePackJson(raw: unknown): ParsedPackBase {
  const format = detectPackFormat(raw);
  if (format === 'curseforge') return parseCurseForgeManifest(raw);
  if (format === 'modrinth') return parseModrinthIndex(raw);
  throw new Error('无法识别的整合包描述文件（既不是 CurseForge manifest.json，也不是 Modrinth modrinth.index.json）');
}

/** 根据加载器 + mod 数量生成推荐的激进调优档案。 */
export function recommendedProfile(modCount: number, loader: LoaderKind = 'vanilla'): LaunchProfile {
  const packClass = classifyPack(loader, modCount);
  return {
    allocation: 'aggressive',
    gc: 'auto',
    pretouch: true,
    stringDedup: true,
    cds: { mode: 'auto' },
    packProfile: packClass,
    loader,
    modCount,
  };
}

/**
 * 从整合包描述文件（可直接传 JSON 对象或文本）+ 实际 mods 目录统计做综合评估：
 * 取 pack 文件数与本地 mods 目录 jar 数的较大者作为 mod 数量估计（整合包内 mod 数通常远大于 manifest 的 file 数，
 * 因为一个 mod 可能对应多个项目文件/config）。
 */
export function analyzePack(raw: unknown, localModJarCount = 0): PackAnalysis {
  const parsed = parsePackJson(raw);
  const modCount = Math.max(localModJarCount, parsed.requiredFileCount, parsed.fileCount);
  const packClass = classifyPack(parsed.loader, modCount);
  const recommended: LaunchProfile = { ...recommendedProfile(modCount, parsed.loader), packProfile: packClass };
  return {
    format: parsed.format,
    name: parsed.name,
    minecraftVersion: parsed.minecraftVersion,
    loader: parsed.loader,
    ...(parsed.loaderVersion ? { loaderVersion: parsed.loaderVersion } : {}),
    fileCount: parsed.fileCount,
    requiredFileCount: parsed.requiredFileCount,
    packClass,
    recommended,
  };
}
