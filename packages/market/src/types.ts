export type ResourceType = 'mod' | 'resourcepack' | 'shader';

export type MarketSort = 'relevance' | 'downloads' | 'follows' | 'newest' | 'updated';

export interface MarketSearchParams {
  query?: string;
  type?: ResourceType;
  gameVersion?: string;
  /** fabric / forge / neoforge / quilt */
  loader?: string;
  limit?: number;
  offset?: number;
  sort?: MarketSort;
}

export interface MarketSearchHit {
  projectId: string;
  slug: string;
  title: string;
  description: string;
  projectType: string;
  categories: string[];
  downloads: number;
  follows: number;
  iconUrl?: string;
  latestVersion?: string;
}

export interface MarketSearchResult {
  hits: MarketSearchHit[];
  offset: number;
  limit: number;
  totalHits: number;
}

export interface MarketFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
  sha1?: string;
  sha512?: string;
}

export interface MarketDependency {
  projectId?: string;
  versionId?: string;
  dependencyType: 'required' | 'optional' | 'incompatible' | 'embedded';
}

export interface MarketVersion {
  id: string;
  projectId: string;
  name: string;
  versionNumber: string;
  gameVersions: string[];
  loaders: string[];
  datePublished?: string;
  downloads: number;
  files: MarketFile[];
  dependencies: MarketDependency[];
}

export interface MarketProject {
  id: string;
  slug: string;
  title: string;
  description: string;
  projectType: string;
  categories: string[];
  downloads: number;
  followers: number;
  iconUrl?: string;
  sourceUrl?: string;
  gameVersions: string[];
  loaders: string[];
}

export interface MarketVersionQuery {
  gameVersion?: string;
  loader?: string;
}

/** 服务层可注入的市场接口（便于测试与将来接入 CurseForge）。 */
export interface MarketApi {
  search(params: MarketSearchParams): Promise<MarketSearchResult>;
  project(idOrSlug: string): Promise<MarketProject>;
  versions(projectIdOrSlug: string, query?: MarketVersionQuery): Promise<MarketVersion[]>;
  version(versionId: string): Promise<MarketVersion>;
  projects(ids: string[]): Promise<MarketProject[]>;
}
