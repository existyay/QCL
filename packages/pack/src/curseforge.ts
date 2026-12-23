import type { LoaderKind } from '@qcl/tuning';

export interface ParsedPackBase {
  format: 'curseforge' | 'modrinth';
  name: string;
  version?: string;
  author?: string;
  minecraftVersion: string;
  loader: LoaderKind;
  loaderVersion?: string;
  /** 所有文件条目（包含客户端不需要的） */
  fileCount: number;
  /** 客户端需要下载/存在的文件数 */
  requiredFileCount: number;
  optionalFileCount: number;
}

export interface ParsedCurseForgePack extends ParsedPackBase {
  format: 'curseforge';
  overridesDir: string;
}

export interface CurseForgeManifestFile {
  projectID: number;
  fileID: number;
  required?: boolean;
}

export interface CurseForgeManifest {
  minecraft: { version: string; modLoaders?: Array<{ id: string; primary?: boolean }> };
  manifestType?: string;
  manifestVersion?: string;
  name?: string;
  version?: string;
  author?: string;
  files?: CurseForgeManifestFile[];
  overrides?: string;
}

export function loaderFromCurseForgeId(loaderId: string): { loader: LoaderKind; loaderVersion?: string } {
  const [prefix, ...rest] = loaderId.split('-');
  const version = rest.join('-') || undefined;
  const key = (prefix ?? '').toLowerCase();
  let loader: LoaderKind = 'unknown';
  if (key === 'forge') loader = 'forge';
  else if (key === 'neoforge') loader = 'neoforge';
  else if (key === 'fabric') loader = 'fabric';
  else if (key === 'quilt') loader = 'quilt';
  return { loader, ...(version ? { loaderVersion: version } : {}) };
}

export function parseCurseForgeManifest(raw: unknown): ParsedCurseForgePack {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('CurseForge manifest.json 不是合法对象');
  }
  const m = raw as Partial<CurseForgeManifest>;
  if (!m.minecraft || typeof m.minecraft.version !== 'string' || !Array.isArray(m.files)) {
    throw new Error('CurseForge manifest.json 缺少 minecraft.version 或 files');
  }
  const files = m.files.filter((f): f is CurseForgeManifestFile => !!f && typeof f === 'object');
  const required = files.filter((f) => f.required !== false);
  const optional = files.length - required.length;
  const loaders = m.minecraft.modLoaders ?? [];
  const primary = loaders.find((l) => l.primary) ?? loaders[0];
  const detected = primary ? loaderFromCurseForgeId(String(primary.id)) : { loader: 'vanilla' as LoaderKind };
  return {
    format: 'curseforge',
    name: typeof m.name === 'string' && m.name ? m.name : '未命名整合包',
    ...(typeof m.version === 'string' ? { version: m.version } : {}),
    ...(typeof m.author === 'string' ? { author: m.author } : {}),
    minecraftVersion: m.minecraft.version,
    loader: detected.loader,
    ...(detected.loaderVersion ? { loaderVersion: detected.loaderVersion } : {}),
    fileCount: files.length,
    requiredFileCount: required.length,
    optionalFileCount: optional,
    overridesDir: typeof m.overrides === 'string' && m.overrides ? m.overrides : 'overrides',
  };
}
