import fs from 'node:fs/promises';
import path from 'node:path';
import type { ArgumentEntry, Library, VersionJson, LoadedVersion } from './types';
import { LauncherError } from './types';

function dedupeLibraries(libs: Library[]): Library[] {
  const seen = new Set<string>();
  const out: Library[] = [];
  for (const lib of libs) {
    // key 忽略版本：子版本覆盖同 group:artifact[:classifier] 的父版本库
    const parts = lib.name.split('@')[0]!.split(':');
    const key = `${parts[0] ?? ''}:${parts[1] ?? ''}:${parts[3] ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(lib);
  }
  return out;
}

/**
 * 合并继承链上的子版本与父版本。
 * 语义：
 * - 标量字段：子版本优先
 * - libraries：子库在前 + 父库在后（同 group:artifact:classifier 去重，子版本胜出）
 * - arguments.game / arguments.jvm：子在前 + 父在后
 * - minecraftArguments：子版本若定义则取代父版本
 */
export function mergeVersionJson(parent: VersionJson, child: VersionJson): VersionJson {
  const merged: VersionJson = {
    ...parent,
    ...child,
    id: child.id,
    libraries: dedupeLibraries([...(child.libraries ?? []), ...(parent.libraries ?? [])]),
    downloads: { ...(parent.downloads ?? {}), ...(child.downloads ?? {}) },
    javaVersion: child.javaVersion ?? parent.javaVersion,
    assetIndex: child.assetIndex ?? parent.assetIndex,
    assets: child.assets ?? parent.assets,
    logging: child.logging?.client ? child.logging : parent.logging,
    releaseTime: child.releaseTime ?? parent.releaseTime,
    time: child.time ?? parent.time,
  };
  const gameArgs: ArgumentEntry[] = [...(child.arguments?.game ?? []), ...(parent.arguments?.game ?? [])];
  const jvmArgs: ArgumentEntry[] = [...(child.arguments?.jvm ?? []), ...(parent.arguments?.jvm ?? [])];
  delete merged.arguments;
  if (gameArgs.length > 0 || jvmArgs.length > 0) {
    merged.arguments = {};
    if (gameArgs.length > 0) merged.arguments.game = gameArgs;
    if (jvmArgs.length > 0) merged.arguments.jvm = jvmArgs;
  }
  if (child.minecraftArguments !== undefined) {
    merged.minecraftArguments = child.minecraftArguments;
  } else if (parent.minecraftArguments !== undefined) {
    merged.minecraftArguments = parent.minecraftArguments;
  }
  if (child.mainClass !== undefined) merged.mainClass = child.mainClass;
  return merged;
}

export function validateVersionJson(raw: unknown, fallbackId?: string): VersionJson {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new LauncherError('版本 JSON 不是对象', 'VERSION_INVALID_JSON');
  }
  const v = raw as Record<string, unknown>;
  const id = typeof v.id === 'string' ? v.id : fallbackId;
  if (!id) throw new LauncherError('版本 JSON 缺少 id', 'VERSION_INVALID_JSON');
  if (v.libraries !== undefined && !Array.isArray(v.libraries)) {
    throw new LauncherError('版本 JSON 的 libraries 必须是数组', 'VERSION_INVALID_JSON');
  }
  const rawLibs = (v.libraries as unknown[] | undefined) ?? [];
  const libraries: Library[] = [];
  for (const item of rawLibs) {
    if (!item || typeof item !== 'object' || typeof (item as { name?: unknown }).name !== 'string') {
      throw new LauncherError('版本 JSON 的 libraries 中存在缺少 name 的项', 'VERSION_INVALID_JSON');
    }
    // SAFETY: 上一个循环已验证每项是对象且 name 为 string；其余字段由库解析器按可选字段读取。
    libraries.push(item as Library);
  }
  return { ...v, id, libraries };
}

export function versionDir(gameDir: string, versionId: string): string {
  return path.join(gameDir, 'versions', versionId);
}

export function versionJsonPath(gameDir: string, versionId: string): string {
  return path.join(versionDir(gameDir, versionId), `${versionId}.json`);
}

export function clientJarPath(gameDir: string, jarVersion: string): string {
  return path.join(versionDir(gameDir, jarVersion), `${jarVersion}.jar`);
}

export function nativesDir(gameDir: string, versionId: string): string {
  return path.join(versionDir(gameDir, versionId), 'natives');
}

async function readJsonFile(file: string, code: string): Promise<unknown> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    throw new LauncherError(`找不到版本文件: ${file}`, code, err);
  }
  try {
    // 去掉可能存在的 UTF-8 BOM
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new LauncherError(`版本 JSON 解析失败: ${file}`, 'VERSION_BAD_JSON', err);
  }
}

export interface LoadVersionOptions {
  /** 直接提供的 JSON 文本（无需落盘），用于集成测试或远端版本 JSON */
  rawJson?: string;
  /** 覆盖版本 JSON 定位（如自定义目录） */
  versionJsonPathOverride?: string;
}

/** 读取 gameDir/versions/<id>/<id>.json 并沿 inheritsFrom 向上合并。 */
export async function loadVersion(gameDir: string, versionId: string, options: LoadVersionOptions = {}): Promise<LoadedVersion> {
  const chain: string[] = [];
  const seen = new Set<string>();
  let currentId: string | undefined = versionId;
  let rootId = versionId;

  const jsons: VersionJson[] = [];
  while (currentId) {
    if (seen.has(currentId)) {
      throw new LauncherError(`版本继承链存在循环: ${[...chain, currentId].join(' -> ')}`, 'VERSION_CYCLE');
    }
    seen.add(currentId);
    chain.push(currentId);
    let raw: unknown;
    if (chain.length === 1 && options.rawJson !== undefined) {
      try {
        raw = JSON.parse(options.rawJson.replace(/^\uFEFF/, ''));
      } catch (err) {
        throw new LauncherError('版本 JSON 解析失败', 'VERSION_BAD_JSON', err);
      }
    } else {
      const file = chain.length === 1 && options.versionJsonPathOverride
        ? options.versionJsonPathOverride
        : versionJsonPath(gameDir, currentId);
      raw = await readJsonFile(file, chain.length === 1 ? 'VERSION_MISSING' : 'VERSION_PARENT_MISSING');
    }
    const v = validateVersionJson(raw, currentId);
    if (v.id !== currentId && v.inheritsFrom && chain.length > 1) {
      // 父版本 JSON 的 id 与目录名不一致时不强求，但记录实际 id
      v.id = currentId;
    }
    jsons.push(v);
    if (chain.length > 16) {
      throw new LauncherError('版本继承链过深（>16）', 'VERSION_CHAIN_TOO_DEEP');
    }
    const parentId = v.inheritsFrom;
    if (!parentId) {
      rootId = currentId;
      break;
    }
    currentId = parentId;
  }

  const lowest = jsons[jsons.length - 1];
  if (!lowest) {
    throw new LauncherError('版本继承链没有根版本', 'VERSION_NO_ROOT');
  }

  // 从根向子合并，同时计算 client jar 归属：
  // 子版本自带 jar 字段或有 downloads.client 时归属子版本，否则沿用父版本归属。
  let merged: VersionJson = lowest;
  let jarVersion: string = lowest.jar ?? lowest.id;
  for (let i = jsons.length - 2; i >= 0; i--) {
    const child = jsons[i]!;
    const childOwnsJar = child.jar !== undefined || child.downloads?.client !== undefined;
    const childJarVersion = child.jar ?? (childOwnsJar ? child.id : jarVersion);
    merged = mergeVersionJson(merged, child);
    jarVersion = childJarVersion;
  }
  merged.resolvedJarVersion = jarVersion;
  return { version: merged, rootId, chain };
}
