import type { DownloadEntry, Library, RuleContext } from './types';
import { DEFAULT_MINECRAFT_LIBRARIES, mavenPath, parseMavenCoordinate, mavenUrl } from './maven';
import { evaluateRules } from './rules';

export interface ResolvedArtifact {
  name: string;
  /** Maven 仓库内相对路径（即 libraries/ 下的相对位置） */
  path: string;
  url: string;
  sha1?: string;
  size?: number;
  /** 是否是 natives jar（仍需下载，同时会被解压到 natives 目录） */
  isNative?: boolean;
}

export interface NativeJar {
  name: string;
  classifier?: string;
  path: string;
  url: string;
  sha1?: string;
  size?: number;
  exclude: string[];
}

export interface LibraryResolution {
  /** 按顺序进入 classpath 的库 artifact（官方口径：包含 natives classifier jar） */
  classpath: ResolvedArtifact[];
  nativeJars: NativeJar[];
  /** 所有需要下载的 artifact（classpath 库 + native jars） */
  downloads: ResolvedArtifact[];
  skippedByRules: string[];
}

export interface ResolveLibrariesOptions {
  /** 没有 downloads 且没有 url 字段时的默认仓库 */
  defaultRepository?: string;
  /** 是否把 natives classifier jar 也放进 classpath（官方启动器是放进去的，无害且兼容） */
  includeNativeJarsInClasspath?: boolean;
}

function entryToArtifact(
  entry: DownloadEntry | undefined,
  coordName: string,
  defaultRepo: string,
  baseUrl: string,
): { path: string; url: string; sha1?: string; size?: number } {
  const relPath = entry?.path ?? mavenPath(coordName);
  let url = entry?.url;
  if (!url) url = mavenUrl(baseUrl || defaultRepo, coordName);
  const out: { path: string; url: string; sha1?: string; size?: number } = { path: relPath, url };
  if (entry?.sha1 !== undefined) out.sha1 = entry.sha1;
  if (entry?.size !== undefined) out.size = entry.size;
  return out;
}

export function resolveLibraries(
  libraries: Library[] | undefined,
  ctx: RuleContext,
  options: ResolveLibrariesOptions = {},
): LibraryResolution {
  const defaultRepo = options.defaultRepository ?? DEFAULT_MINECRAFT_LIBRARIES;
  const includeNativeInClasspath = options.includeNativeJarsInClasspath ?? true;
  const classpath: ResolvedArtifact[] = [];
  const nativeJars: NativeJar[] = [];
  const downloads: ResolvedArtifact[] = [];
  const skippedByRules: string[] = [];
  const seenPaths = new Set<string>();

  for (const lib of libraries ?? []) {
    if (!evaluateRules(lib.rules, ctx)) {
      skippedByRules.push(lib.name);
      continue;
    }
    let coord;
    try {
      coord = parseMavenCoordinate(lib.name);
    } catch {
      skippedByRules.push(lib.name);
      continue;
    }
    const baseUrl = lib.url ?? defaultRepo;
    const isNativeClassifier = !!coord.classifier && /^natives([-_.]|$)/i.test(coord.classifier);

    // 1) 主 artifact（若 JSON 提供 downloads.artifact 则用它；否则用 Maven 坐标 + 仓库基址推导）
    const artifactEntry = lib.downloads?.artifact;
    const artifact = entryToArtifact(artifactEntry, lib.name, defaultRepo, baseUrl);
    // 若 downloads.classifiers 存在但没有 artifact 且该库是旧式 natives 库，则主 jar 仍按 Maven 坐标推导，
    // 但若坐标推导失败（例如官方 JSON 中省略 artifact 的 natives 库），跳过 classpath 项。
    const hasArtifactSource = !!artifactEntry || !!lib.url || !lib.downloads || !lib.downloads.classifiers;
    if (hasArtifactSource) {
      const art: ResolvedArtifact = { name: lib.name, ...artifact };
      if (isNativeClassifier) {
        const native = { ...art, isNative: true };
        nativeJars.push({
          name: lib.name,
          classifier: coord.classifier,
          path: art.path,
          url: art.url,
          sha1: art.sha1,
          size: art.size,
          exclude: mergeExcludes(lib),
        });
        if (!seenPaths.has(`dl:${art.path}`)) {
          downloads.push(native);
          seenPaths.add(`dl:${art.path}`);
        }
        if (includeNativeInClasspath && !seenPaths.has(`cp:${art.path}`)) {
          classpath.push(native);
          seenPaths.add(`cp:${art.path}`);
        }
      } else if (!seenPaths.has(`cp:${art.path}`) || lib.downloads?.classifiers) {
        const artItem: ResolvedArtifact = { name: lib.name, ...artifact };
        if (!seenPaths.has(`cp:${art.path}`)) {
          classpath.push(artItem);
          seenPaths.add(`cp:${art.path}`);
        }
        if (!seenPaths.has(`dl:${art.path}`)) {
          downloads.push(artItem);
          seenPaths.add(`dl:${art.path}`);
        }
      }
    }

    // 2) 旧式 natives：lib.natives[os] -> classifier -> downloads.classifiers[classifier]
    if (lib.natives) {
      const classifierName = pickNativesClassifier(lib.natives, ctx);
      if (classifierName) {
        const nativeCoordName = `${coord.group}:${coord.artifact}:${coord.version}:${classifierName}`;
        const entry = lib.downloads?.classifiers?.[classifierName];
        const nativeArt = entryToArtifact(entry, nativeCoordName, defaultRepo, baseUrl);
        const native: ResolvedArtifact = { name: `${lib.name}:${classifierName}`, ...nativeArt, isNative: true };
        nativeJars.push({
          name: lib.name,
          classifier: classifierName,
          path: nativeArt.path,
          url: nativeArt.url,
          sha1: nativeArt.sha1,
          size: nativeArt.size,
          exclude: mergeExcludes(lib),
        });
        if (!seenPaths.has(`dl:${nativeArt.path}`)) {
          downloads.push(native);
          seenPaths.add(`dl:${nativeArt.path}`);
        }
      }
    }
  }

  return { classpath, nativeJars, downloads, skippedByRules };
}

function mergeExcludes(lib: Library): string[] {
  const set = new Set<string>(lib.extract?.exclude ?? []);
  // 所有 natives jar 均不应把 META-INF 元数据释放进 natives 目录
  set.add('META-INF/');
  return [...set];
}

function pickNativesClassifier(natives: Record<string, string>, ctx: RuleContext): string | undefined {
  // 可能存在的 key 顺序：<os>-<arch> 更具体，然后 <os>
  const candidates = [
    `${ctx.os}-${ctx.arch}`,
    ctx.os,
    `${ctx.os}-${ctx.arch === 'x64' ? 'x86_64' : ctx.arch}`,
    `${ctx.os}-${ctx.arch === 'x64' ? 'amd64' : ctx.arch}`,
  ];
  for (const key of candidates) {
    const value = natives[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}
