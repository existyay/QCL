import fs from 'node:fs/promises';
import path from 'node:path';
import type { AssetIndexRef, RuleContext, VersionJson } from './types';
import { LauncherError } from './types';
import { assertDownloadSuccess, downloadAll } from './downloader';
import type { DownloadProgress, DownloadTask, FetchLike } from './downloader';
import { defaultRuleContext } from './rules';
import { loadVersion, versionJsonPath } from './version';
import { resolveLibraries } from './library';
import { fileExists } from './hash';

export const MOJANG_MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
export const MOJANG_RESOURCES_URL = 'https://resources.download.minecraft.net/';

interface ManifestEntry {
  id: string;
  url: string;
  sha1?: string;
  type?: string;
}

interface VersionManifest {
  latest?: { release?: string; snapshot?: string };
  versions: ManifestEntry[];
}

interface AssetIndexFile {
  objects?: Record<string, { hash: string; size: number }>;
  virtual?: boolean;
  map_to_resources?: boolean;
}

export type InstallStage = 'manifest' | 'version-json' | 'client' | 'libraries' | 'assets' | 'done';

export interface InstallProgress {
  stage: InstallStage;
  completed: number;
  total: number;
  detail?: string;
  bytesDone?: number;
  bytesTotal?: number;
}

export interface InstallOptions {
  gameDir: string;
  versionId: string;
  manifestUrl?: string;
  /** 资源对象下载基址，默认 Mojang 官方；镜像场景可替换 */
  assetsBaseUrl?: string;
  /** URL 改写器（例如 BMCLAPI 镜像），对所有下载 URL 生效 */
  rewriteUrl?: (url: string) => string;
  ruleContext?: RuleContext;
  concurrency?: number;
  retries?: number;
  fetchImpl?: FetchLike;
  onProgress?: (progress: InstallProgress) => void;
}

export interface InstallResult {
  versionId: string;
  version: VersionJson;
  downloadedFiles: number;
  skippedFiles: number;
  libraries: number;
  natives: number;
  assets: number;
  chain: string[];
}

function asManifest(raw: unknown): VersionManifest {
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { versions?: unknown }).versions)) {
    throw new LauncherError('版本清单格式不正确', 'MANIFEST_INVALID');
  }
  const versions = (raw as { versions: unknown[] }).versions.flatMap((item): ManifestEntry[] => {
    if (!item || typeof item !== 'object') return [];
    const e = item as Record<string, unknown>;
    if (typeof e.id !== 'string' || typeof e.url !== 'string') return [];
    return [{ id: e.id, url: e.url, sha1: typeof e.sha1 === 'string' ? e.sha1 : undefined, type: typeof e.type === 'string' ? e.type : undefined }];
  });
  return { versions };
}

async function fetchJson(fetchImpl: FetchLike, url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url);
  } catch (err) {
    throw new LauncherError(`请求失败: ${url}（${err instanceof Error ? err.message : String(err)}）`, 'MANIFEST_FETCH_FAILED', err);
  }
  if (!res.ok) throw new LauncherError(`请求失败 HTTP ${res.status}: ${url}`, 'MANIFEST_FETCH_FAILED');
  return res.json();
}

function progressAdapter(
  stage: InstallStage,
  onProgress: InstallOptions['onProgress'],
  detail?: string,
): (p: DownloadProgress) => void {
  return (p) => {
    onProgress?.({
      stage,
      completed: p.completed + p.failed,
      total: p.total,
      detail,
      bytesDone: p.bytesDone,
      bytesTotal: p.bytesTotal,
    });
  };
}

/**
 * 完整安装一个来自官方 manifest 的版本（含继承链）：
 * 版本 JSON → client jar → libraries + natives jars + log4j 配置 → asset index → assets objects（含 legacy virtual 拷贝）。
 *
 * 注意：Fabric / Forge / NeoForge 的自定义版本 JSON 不在官方 manifest 里，本函数只能安装它们在 manifest 中的父版本。
 */
export async function installVersion(options: InstallOptions): Promise<InstallResult> {
  const gameDir = path.resolve(options.gameDir);
  const versionId = options.versionId;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  const rewrite = options.rewriteUrl ?? ((u: string) => u);
  const ruleCtx = options.ruleContext ?? defaultRuleContext();
  const concurrency = options.concurrency ?? 16;
  const retries = options.retries ?? 2;
  const assetsBase = options.assetsBaseUrl ?? MOJANG_RESOURCES_URL;

  const progress = (stage: InstallStage, detail?: string): ((p: DownloadProgress) => void) =>
    progressAdapter(stage, options.onProgress, detail);

  // 1) manifest
  options.onProgress?.({ stage: 'manifest', completed: 0, total: 1, detail: versionId });
  const manifestUrl = rewrite(options.manifestUrl ?? MOJANG_MANIFEST_URL);
  const manifest = asManifest(await fetchJson(fetchImpl, manifestUrl));
  const entryById = new Map(manifest.versions.map((e) => [e.id, e]));

  // 2) 沿 inheritsFrom 下载整条链上的版本 JSON（官方 manifest 中存在的才可下载；自定义加载器版本需已存在于本地）
  const chainJsons = new Map<string, VersionJson>();
  let current: string | undefined = versionId;
  const chainSeen = new Set<string>();
  let downloadedFiles = 0;
  let skippedFiles = 0;
  while (current) {
    if (chainSeen.has(current)) throw new LauncherError(`版本继承链存在循环: ${current}`, 'VERSION_CYCLE');
    chainSeen.add(current);
    const file = versionJsonPath(gameDir, current);
    const entry = entryById.get(current);
    if (entry) {
      const task: DownloadTask = { url: rewrite(entry.url), dest: file, sha1: entry.sha1, label: `version-json:${current}` };
      // 版本 JSON 有小概率被本地改过（sha1 不匹配）；下载器失败会报出，避免静默使用坏文件
      const report = await downloadAll([task], {
        concurrency: 1,
        retries,
        fetchImpl,
        onProgress: progress('version-json', current),
      });
      assertDownloadSuccess(report);
      downloadedFiles += report.completed - report.skipped;
      skippedFiles += report.skipped;
    } else if (!(await fileExists(file))) {
      throw new LauncherError(
        `无法找到版本 ${current} 的 JSON：它不在官方 manifest 中，本地也未安装。自定义加载器版本请先安装（或手动放入 versions/${current}/${current}.json）。`,
        'VERSION_NOT_FOUND',
      );
    }
    let rawJson: string;
    try {
      rawJson = await fs.readFile(file, 'utf8');
    } catch (err) {
      throw new LauncherError(`读取版本 JSON 失败: ${file}`, 'VERSION_MISSING', err);
    }
    let parsed: VersionJson;
    try {
      parsed = JSON.parse(rawJson.replace(/^\uFEFF/, '')) as VersionJson;
    } catch (err) {
      throw new LauncherError(`版本 JSON 解析失败: ${file}`, 'VERSION_BAD_JSON', err);
    }
    chainJsons.set(current, parsed);
    current = typeof parsed.inheritsFrom === 'string' ? parsed.inheritsFrom : undefined;
  }

  // 3) 合并继承链
  const loaded = await loadVersion(gameDir, versionId);
  const version = loaded.version;

  // 4) 组装下载任务：libraries / natives jars / client jar / log4j config
  const libResolution = resolveLibraries(version.libraries, ruleCtx);
  const commonTasks: DownloadTask[] = libResolution.downloads.map((art) => ({
    url: rewrite(art.url),
    dest: path.join(gameDir, 'libraries', art.path),
    sha1: art.sha1,
    size: art.size,
    label: `library:${art.name}`,
  }));

  for (const [id, json] of chainJsons) {
    const client = json.downloads?.client;
    if (!client) continue;
    const dest = path.join(gameDir, 'versions', id, `${id}.jar`);
    commonTasks.push({ url: rewrite(client.url), dest, sha1: client.sha1, size: client.size, label: `client:${id}` });
  }

  const logCfg = version.logging?.client?.file;
  if (logCfg) {
    commonTasks.push({
      url: rewrite(logCfg.url),
      dest: path.join(gameDir, 'assets', 'log_configs', logCfg.id),
      sha1: logCfg.sha1,
      size: logCfg.size,
      label: `logging:${logCfg.id}`,
    });
  }

  options.onProgress?.({ stage: 'libraries', completed: 0, total: commonTasks.length, detail: `${commonTasks.length} 个文件` });
  const commonReport = await downloadAll(commonTasks, {
    concurrency,
    retries,
    fetchImpl,
    onProgress: progress('libraries'),
  });
  assertDownloadSuccess(commonReport);
  downloadedFiles += commonReport.completed - commonReport.skipped;
  skippedFiles += commonReport.skipped;

  // 5) asset index + assets objects
  let assetCount = 0;
  const assetIndex: AssetIndexRef | undefined = version.assetIndex;
  if (assetIndex) {
    const indexPath = path.join(gameDir, 'assets', 'indexes', `${assetIndex.id}.json`);
    if (assetIndex.url) {
      const indexTask: DownloadTask = {
        url: rewrite(assetIndex.url),
        dest: indexPath,
        sha1: assetIndex.sha1,
        size: assetIndex.size,
        label: `asset-index:${assetIndex.id}`,
      };
      const indexReport = await downloadAll([indexTask], { concurrency: 1, retries, fetchImpl });
      assertDownloadSuccess(indexReport);
      downloadedFiles += indexReport.completed - indexReport.skipped;
      skippedFiles += indexReport.skipped;
    } else if (!(await fileExists(indexPath))) {
      throw new LauncherError(`资源索引 ${assetIndex.id} 缺少 url 且本地不存在`, 'ASSET_INDEX_MISSING');
    }
    const indexParsed = JSON.parse(await fs.readFile(indexPath, 'utf8')) as AssetIndexFile;
    const objects = indexParsed.objects ?? {};
    const base = assetsBase.endsWith('/') ? assetsBase : `${assetsBase}/`;
    const assetTasks: DownloadTask[] = [];
    for (const obj of Object.values(objects)) {
      if (!obj || typeof obj.hash !== 'string' || obj.hash.length < 2) continue;
      assetTasks.push({
        url: rewrite(`${base}${obj.hash.slice(0, 2)}/${obj.hash}`),
        dest: path.join(gameDir, 'assets', 'objects', obj.hash.slice(0, 2), obj.hash),
        sha1: obj.hash,
        size: obj.size,
        label: `asset:${obj.hash}`,
      });
    }
    options.onProgress?.({ stage: 'assets', completed: 0, total: assetTasks.length, detail: `${assetTasks.length} 个资源对象` });
    const assetReport = await downloadAll(assetTasks, {
      concurrency,
      retries,
      fetchImpl,
      onProgress: progress('assets'),
    });
    assertDownloadSuccess(assetReport);
    downloadedFiles += assetReport.completed - assetReport.skipped;
    skippedFiles += assetReport.skipped;
    assetCount = assetTasks.length;

    // 1.7 及更早版本：virtual / map_to_resources 资源需要按路径名物化
    if (indexParsed.virtual === true || indexParsed.map_to_resources === true) {
      const virtualDir = path.join(gameDir, 'assets', 'virtual', assetIndex.id);
      const resourceDir = path.join(gameDir, 'resources');
      for (const [name, obj] of Object.entries(objects)) {
        const src = path.join(gameDir, 'assets', 'objects', obj.hash.slice(0, 2), obj.hash);
        const targetRoot = indexParsed.map_to_resources === true ? resourceDir : virtualDir;
        const target = path.resolve(targetRoot, name);
        // 防路径穿越（恶意资源索引）
        if (target !== path.resolve(targetRoot) && !target.startsWith(path.resolve(targetRoot) + path.sep)) continue;
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(src, target);
      }
    }
  }

  options.onProgress?.({ stage: 'done', completed: downloadedFiles, total: downloadedFiles + skippedFiles, detail: versionId });
  return {
    versionId,
    version,
    downloadedFiles,
    skippedFiles,
    libraries: libResolution.downloads.length,
    natives: libResolution.nativeJars.length,
    assets: assetCount,
    chain: loaded.chain,
  };
}

/** 把已安装版本按虚拟资源规则再次物化（仅安装阶段需要；导出便于维护脚本复用） */
export async function materializeVirtualAssets(gameDir: string, indexId: string): Promise<number> {
  const indexPath = path.join(gameDir, 'assets', 'indexes', `${indexId}.json`);
  const raw = await fs.readFile(indexPath, 'utf8');
  const parsed = JSON.parse(raw) as AssetIndexFile;
  const targetDir = path.join(gameDir, 'assets', 'virtual', indexId);
  let count = 0;
  for (const [name, obj] of Object.entries(parsed.objects ?? {})) {
    const src = path.join(gameDir, 'assets', 'objects', obj.hash.slice(0, 2), obj.hash);
    const target = path.resolve(targetDir, name);
    if (!target.startsWith(path.resolve(targetDir) + path.sep)) continue;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(src, target);
    count++;
  }
  return count;
}
