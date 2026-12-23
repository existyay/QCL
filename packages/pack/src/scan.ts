import fs from 'node:fs';
import path from 'node:path';
import type { LoaderKind } from '@qcl/tuning';

export interface ModsScan {
  modsDir: string;
  jarCount: number;
  disabledCount: number;
  totalBytes: number;
  largest: Array<{ name: string; bytes: number }>;
}

/** 扫描 mods 目录（不存在时返回 0），用于推断整合包等级和推荐内存。 */
export function scanModsDir(modsDir: string): ModsScan {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(modsDir, { withFileTypes: true });
  } catch {
    return { modsDir, jarCount: 0, disabledCount: 0, totalBytes: 0, largest: [] };
  }
  let jarCount = 0;
  let disabledCount = 0;
  let totalBytes = 0;
  const jars: Array<{ name: string; bytes: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('.jar')) {
      try {
        const bytes = fs.statSync(path.join(modsDir, entry.name)).size;
        jarCount++;
        totalBytes += bytes;
        jars.push({ name: entry.name, bytes });
      } catch {
        // 文件在扫描过程中被删除/锁定：忽略
      }
    } else if (lower.endsWith('.jar.disabled') || lower.endsWith('.disabled')) {
      disabledCount++;
    }
  }
  jars.sort((a, b) => b.bytes - a.bytes);
  return { modsDir, jarCount, disabledCount, totalBytes, largest: jars.slice(0, 5) };
}

export interface LoaderDetectionInput {
  id?: string;
  mainClass?: string;
  libraries?: Array<{ name: string }>;
  inheritsFrom?: string;
}

export interface LoaderDetection {
  loader: LoaderKind;
  loaderVersion?: string;
  evidence: string;
}

function loaderFromLibName(name: string): { loader: LoaderKind; version?: string } | undefined {
  const parts = name.split(':');
  const group = (parts[0] ?? '').toLowerCase();
  const artifact = (parts[1] ?? '').toLowerCase();
  const version = parts[2];
  if (group === 'net.fabricmc' && artifact === 'fabric-loader') return { loader: 'fabric', version };
  if (group === 'org.quiltmc' && artifact === 'quilt-loader') return { loader: 'quilt', version };
  if (group === 'net.neoforged' && (artifact === 'neoforge' || artifact === 'fancymodloader' || artifact === 'fmlloader')) {
    return { loader: 'neoforge', version };
  }
  if (group === 'net.minecraftforge' && (artifact === 'forge' || artifact === 'fmlloader' || artifact === 'minecraftforge')) {
    return { loader: 'forge', version };
  }
  if (group === 'net.minecraftforge' && artifact === 'launchwrapper') return { loader: 'forge' };
  return undefined;
}

/**
 * 根据版本 JSON 的 mainClass / 库依赖 / 版本 id 识别模组加载器。
 * 不仅在启动时决定提示，也用于给整合包分级和预配置调优方案。
 */
export function detectLoaderFromVersion(input: LoaderDetectionInput): LoaderDetection {
  const libs = input.libraries ?? [];
  for (const lib of libs) {
    const hit = loaderFromLibName(lib.name);
    if (hit) return { loader: hit.loader, ...(hit.version ? { loaderVersion: hit.version } : {}), evidence: `library ${lib.name}` };
  }
  const main = (input.mainClass ?? '').toLowerCase();
  if (main.includes('quilt')) return { loader: 'quilt', evidence: `mainClass ${input.mainClass}` };
  if (main.includes('fabricmc') || main.includes('fabric-loader')) return { loader: 'fabric', evidence: `mainClass ${input.mainClass}` };
  if (main.includes('neoforged')) return { loader: 'neoforge', evidence: `mainClass ${input.mainClass}` };
  if (main.includes('forge') || main.includes('launchwrapper')) return { loader: 'forge', evidence: `mainClass ${input.mainClass}` };

  const id = (input.id ?? '').toLowerCase();
  if (id.includes('neoforge')) return { loader: 'neoforge', evidence: `id ${input.id}` };
  if (id.includes('quilt')) return { loader: 'quilt', evidence: `id ${input.id}` };
  if (id.includes('fabric')) return { loader: 'fabric', evidence: `id ${input.id}` };
  if (id.includes('forge')) return { loader: 'forge', evidence: `id ${input.id}` };
  return { loader: 'vanilla', evidence: input.mainClass ? `mainClass ${input.mainClass}` : 'no loader hints' };
}
