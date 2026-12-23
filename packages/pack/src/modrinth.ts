import type { LoaderKind } from '@qcl/tuning';
import type { ParsedPackBase } from './curseforge';

export interface ModrinthIndexFile {
  path: string;
  hashes?: { sha1?: string; sha512?: string };
  env?: { client?: string; server?: string };
  downloads?: string[];
  fileSize?: number;
}

export interface ModrinthIndex {
  formatVersion?: number;
  game?: string;
  versionId?: string;
  name?: string;
  files?: ModrinthIndexFile[];
  dependencies?: Record<string, string>;
}

export interface ParsedModrinthPack extends ParsedPackBase {
  format: 'modrinth';
  /** 需要客户端安装的文件数（env.client !== "unsupported"） */
  clientFileCount: number;
  totalDownloadBytes: number;
}

function loaderFromModrinthDependencies(deps: Record<string, string>): { loader: LoaderKind; loaderVersion?: string } {
  if (typeof deps['neoforge'] === 'string') return { loader: 'neoforge', loaderVersion: deps['neoforge'] };
  if (typeof deps['forge'] === 'string') return { loader: 'forge', loaderVersion: deps['forge'] };
  if (typeof deps['fabric-loader'] === 'string') return { loader: 'fabric', loaderVersion: deps['fabric-loader'] };
  if (typeof deps['quilt-loader'] === 'string') return { loader: 'quilt', loaderVersion: deps['quilt-loader'] };
  return { loader: 'vanilla' };
}

export function parseModrinthIndex(raw: unknown): ParsedModrinthPack {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Modrinth modrinth.index.json 不是合法对象');
  }
  const m = raw as Partial<ModrinthIndex>;
  if (!m.dependencies || typeof m.dependencies !== 'object' || !Array.isArray(m.files)) {
    throw new Error('Modrinth index 缺少 dependencies 或 files');
  }
  if (typeof m.dependencies.minecraft !== 'string') {
    throw new Error('Modrinth index 缺少 dependencies.minecraft');
  }
  const files = m.files.filter((f): f is ModrinthIndexFile => !!f && typeof f === 'object');
  const clientFiles = files.filter((f) => f.env?.client !== 'unsupported');
  const serverOnly = files.length - clientFiles.length;
  const loader = loaderFromModrinthDependencies(m.dependencies);
  const totalBytes = files.reduce((sum, f) => sum + (typeof f.fileSize === 'number' ? f.fileSize : 0), 0);
  return {
    format: 'modrinth',
    name: typeof m.name === 'string' && m.name ? m.name : '未命名整合包',
    ...(typeof m.versionId === 'string' ? { version: m.versionId } : {}),
    minecraftVersion: m.dependencies.minecraft,
    loader: loader.loader,
    ...(loader.loaderVersion ? { loaderVersion: loader.loaderVersion } : {}),
    fileCount: files.length,
    requiredFileCount: clientFiles.length,
    optionalFileCount: serverOnly,
    clientFileCount: clientFiles.length,
    totalDownloadBytes: totalBytes,
  };
}
