/**
 * Minecraft version JSON / launch data model (Mojang 官方格式 + Forge/Fabric 扩展字段)。
 */

export type OsName = 'windows' | 'osx' | 'linux';

export interface RuleOs {
  name?: string;
  version?: string;
  arch?: string;
}

export interface Rule {
  action: 'allow' | 'disallow';
  os?: RuleOs;
  /** 每个 feature 都必须与运行时布尔值一致 */
  features?: Record<string, boolean>;
}

export interface RuleContext {
  os: OsName;
  /** e.g. "10.0.22631" / "14.5" / "6.8.0" */
  osVersion: string;
  /** Node 风格的 process.arch: x64 / ia32 / arm64 / arm */
  arch: string;
  features: Record<string, boolean>;
}

export interface DownloadEntry {
  path?: string;
  sha1?: string;
  size?: number;
  url: string;
}

export interface LibraryDownloads {
  artifact?: DownloadEntry;
  classifiers?: Record<string, DownloadEntry>;
}

export interface LibraryExtract {
  exclude?: string[];
}

export interface Library {
  name: string;
  /** Maven 仓库基址，Fabric/Forge 的库常带此字段而没有 downloads */
  url?: string;
  rules?: Rule[];
  downloads?: LibraryDownloads;
  /** 旧格式：os 名 -> classifier 名，例如 { windows: "natives-windows" } */
  natives?: Record<string, string>;
  extract?: LibraryExtract;
  sha1?: string;
  size?: number;
  clientreq?: boolean;
  serverreq?: boolean;
}

export type ArgumentEntry = string | { rules?: Rule[]; value: string | string[] };

export interface Arguments {
  game?: ArgumentEntry[];
  jvm?: ArgumentEntry[];
}

export interface AssetIndexRef {
  id: string;
  sha1?: string;
  size?: number;
  totalSize?: number;
  url?: string;
}

export interface LoggingFile {
  id: string;
  sha1?: string;
  size?: number;
  url: string;
}

export interface LoggingConfig {
  argument?: string;
  file?: LoggingFile;
  type?: string;
}

export interface VersionJson {
  id: string;
  type?: string;
  inheritsFrom?: string;
  mainClass?: string;
  minecraftArguments?: string;
  arguments?: Arguments;
  libraries?: Library[];
  assetIndex?: AssetIndexRef;
  assets?: string;
  downloads?: {
    client?: DownloadEntry;
    client_mappings?: DownloadEntry;
    server?: DownloadEntry;
    [key: string]: DownloadEntry | undefined;
  };
  javaVersion?: { component?: string; majorVersion: number };
  logging?: { client?: LoggingConfig };
  releaseTime?: string;
  time?: string;
  minimumLauncherVersion?: number;
  complianceLevel?: number;
  /** Forge 等使用：指定使用哪个版本目录下的 client jar */
  jar?: string;
  /** 继承合并时记录 client jar 所属版本 */
  resolvedJarVersion?: string;
}

export interface AuthProfile {
  username: string;
  uuid: string;
  accessToken: string;
  userType: 'legacy' | 'mojang' | 'msa';
}

export interface LoadedVersion {
  /** 最终（合并继承链后）的版本描述 */
  version: VersionJson;
  /** 根版本（最底层父版本）的 id，用于定位 client jar 回退 */
  rootId: string;
  /** 继承链，从子到父 */
  chain: string[];
}

export class LauncherError extends Error {
  constructor(
    message: string,
    readonly code: string,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'LauncherError';
  }
}
