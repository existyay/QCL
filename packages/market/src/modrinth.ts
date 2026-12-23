import type {
  MarketApi,
  MarketDependency,
  MarketFile,
  MarketProject,
  MarketSearchHit,
  MarketSearchParams,
  MarketSearchResult,
  MarketVersion,
  MarketVersionQuery,
} from './types';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface MarketClientOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  userAgent?: string;
  /** 内存缓存 TTL，默认 5 分钟 */
  cacheTtlMs?: number;
  timeoutMs?: number;
}

interface CacheEntry {
  expires: number;
  value: unknown;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function parseFile(raw: unknown): MarketFile | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const f = raw as Record<string, unknown>;
  const url = asString(f.url);
  if (!url) return undefined;
  const hashes = f.hashes && typeof f.hashes === 'object' ? (f.hashes as Record<string, unknown>) : {};
  const file: MarketFile = {
    url,
    filename: asString(f.filename, 'download.bin'),
    primary: f.primary === true,
    size: asNumber(f.size),
  };
  if (typeof hashes.sha1 === 'string') file.sha1 = hashes.sha1;
  if (typeof hashes.sha512 === 'string') file.sha512 = hashes.sha512;
  return file;
}

function parseDependency(raw: unknown): MarketDependency | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  const type = asString(d.dependency_type, 'required');
  const dependencyType =
    type === 'optional' || type === 'incompatible' || type === 'embedded' ? type : 'required';
  const dep: MarketDependency = { dependencyType };
  if (typeof d.project_id === 'string' && d.project_id) dep.projectId = d.project_id;
  if (typeof d.version_id === 'string' && d.version_id) dep.versionId = d.version_id;
  return dep;
}

export function parseVersion(raw: unknown): MarketVersion {
  const v = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const files = Array.isArray(v.files)
    ? v.files.map(parseFile).filter((f): f is MarketFile => !!f)
    : [];
  const dependencies = Array.isArray(v.dependencies)
    ? v.dependencies.map(parseDependency).filter((d): d is MarketDependency => !!d)
    : [];
  return {
    id: asString(v.id),
    projectId: asString(v.project_id),
    name: asString(v.name, asString(v.version_number)),
    versionNumber: asString(v.version_number),
    gameVersions: asStringArray(v.game_versions),
    loaders: asStringArray(v.loaders),
    ...(typeof v.date_published === 'string' ? { datePublished: v.date_published } : {}),
    downloads: asNumber(v.downloads),
    files,
    dependencies,
  };
}

export function parseProject(raw: unknown): MarketProject {
  const p = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    id: asString(p.id),
    slug: asString(p.slug),
    title: asString(p.title, '未命名项目'),
    description: asString(p.description),
    projectType: asString(p.project_type, 'mod'),
    categories: asStringArray(p.categories),
    downloads: asNumber(p.downloads),
    followers: asNumber(p.followers),
    ...(typeof p.icon_url === 'string' && p.icon_url ? { iconUrl: p.icon_url } : {}),
    ...(typeof p.source_url === 'string' ? { sourceUrl: p.source_url } : {}),
    gameVersions: asStringArray(p.game_versions),
    loaders: asStringArray(p.loaders),
  };
}

export function parseSearch(raw: unknown): MarketSearchResult {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawHits = Array.isArray(r.hits) ? r.hits : [];
  const hits: MarketSearchHit[] = [];
  for (const item of rawHits) {
    if (!item || typeof item !== 'object') continue;
    const h = item as Record<string, unknown>;
    const hit: MarketSearchHit = {
      projectId: asString(h.project_id),
      slug: asString(h.slug),
      title: asString(h.title, '未命名项目'),
      description: asString(h.description),
      projectType: asString(h.project_type, 'mod'),
      categories: asStringArray(h.categories),
      downloads: asNumber(h.downloads),
      follows: asNumber(h.follows),
    };
    if (typeof h.icon_url === 'string' && h.icon_url) hit.iconUrl = h.icon_url;
    if (typeof h.latest_version === 'string') hit.latestVersion = h.latest_version;
    hits.push(hit);
  }
  return {
    hits,
    offset: asNumber(r.offset),
    limit: asNumber(r.limit),
    totalHits: asNumber(r.total_hits),
  };
}

/**
 * Modrinth API 客户端（https://docs.modrinth.com/api/）。
 * 只使用公开读接口；安装流程由服务层负责落盘与依赖解析。
 */
export class MarketClient implements MarketApi {
  readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly userAgent: string;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: MarketClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://api.modrinth.com/v2').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.userAgent = options.userAgent ?? 'QCL/1.0 (Quick MC Launcher)';
    this.cacheTtlMs = options.cacheTtlMs ?? 5 * 60_000;
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  private async fetchJson<T>(url: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('User-Agent', this.userAgent);
    headers.set('Accept', 'application/json');
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new Error(`无法连接 Modrinth：${err instanceof Error ? err.message : String(err)}`);
    }
    if (!response.ok) {
      let detail = '';
      try {
        detail = (await response.text()).slice(0, 240);
      } catch {
        detail = '';
      }
      throw new Error(`Modrinth 请求失败 HTTP ${response.status}${detail ? `：${detail}` : ''}`);
    }
    return (await response.json()) as T;
  }

  private async cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    const now = Date.now();
    if (hit && hit.expires > now) return hit.value as T;
    const value = await loader();
    this.cache.set(key, { expires: now + this.cacheTtlMs, value });
    return value;
  }

  async search(params: MarketSearchParams): Promise<MarketSearchResult> {
    const type = params.type ?? 'mod';
    const facets: string[][] = [[`project_type:${type}`]];
    if (params.gameVersion) facets.push([`versions:${params.gameVersion}`]);
    if (type === 'mod' && params.loader && params.loader !== 'vanilla' && params.loader !== 'unknown') {
      facets.push([`categories:${params.loader}`]);
    }
    const query = new URLSearchParams({
      query: params.query?.trim() ?? '',
      limit: String(Math.min(Math.max(params.limit ?? 20, 1), 100)),
      offset: String(Math.max(params.offset ?? 0, 0)),
      index: params.sort ?? 'relevance',
      facets: JSON.stringify(facets),
    });
    const url = `${this.baseUrl}/search?${query.toString()}`;
    const cacheKey = `search:${url}`;
    return this.cached(cacheKey, async () => parseSearch(await this.fetchJson<unknown>(url)));
  }

  async project(idOrSlug: string): Promise<MarketProject> {
    const url = `${this.baseUrl}/project/${encodeURIComponent(idOrSlug)}`;
    return this.cached(`project:${idOrSlug}`, async () => parseProject(await this.fetchJson<unknown>(url)));
  }

  async versions(projectIdOrSlug: string, query: MarketVersionQuery = {}): Promise<MarketVersion[]> {
    const params = new URLSearchParams();
    if (query.gameVersion) params.set('game_versions', JSON.stringify([query.gameVersion]));
    if (query.loader && query.loader !== 'vanilla' && query.loader !== 'unknown') {
      params.set('loaders', JSON.stringify([query.loader]));
    }
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    const url = `${this.baseUrl}/project/${encodeURIComponent(projectIdOrSlug)}/version${suffix}`;
    return this.cached(`versions:${url}`, async () => {
      const raw = await this.fetchJson<unknown>(url);
      if (!Array.isArray(raw)) return [];
      return raw.map(parseVersion);
    });
  }

  async version(versionId: string): Promise<MarketVersion> {
    const url = `${this.baseUrl}/version/${encodeURIComponent(versionId)}`;
    return this.cached(`version:${versionId}`, async () => parseVersion(await this.fetchJson<unknown>(url)));
  }

  async projects(ids: string[]): Promise<MarketProject[]> {
    if (ids.length === 0) return [];
    const unique = [...new Set(ids)].slice(0, 50);
    const url = `${this.baseUrl}/projects`;
    const raw = await this.fetchJson<unknown>(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: unique }),
    });
    if (!Array.isArray(raw)) return [];
    return raw.map(parseProject);
  }
}
