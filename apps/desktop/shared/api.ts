import type { InstallProgress } from '@qcl/core';
import type {
  ActiveLaunchInfo,
  InstanceSummary,
  LaunchExitEvent,
  LaunchLogEvent,
  LaunchPreview,
  MinecraftVersionSummary,
  ResourceInstallResult,
} from '@qcl/service';
import type {
  MarketProject,
  MarketSearchResult,
  MarketSort,
  MarketVersion,
  ResourceType,
} from '@qcl/market';
import type { JavaInfo, LaunchProfile, SystemProbe } from '@qcl/tuning';

export interface MarketSearchInput {
  query?: string;
  type?: ResourceType;
  instanceId?: string;
  offset?: number;
  limit?: number;
  sort?: MarketSort;
}

export interface ProbePayload {
  probe: SystemProbe;
  java: JavaInfo[];
  paths: { dataDir: string; gameDir: string };
}

export interface GameScreenshot {
  path: string;
  url: string;
  name: string;
  source: 'capture' | 'screenshots' | 'version';
  modifiedAt: number;
}

export interface ConfigPayload {
  dataDir: string;
  gameDir: string;
  config: {
    version: 1;
    gameDir: string;
    defaults?: LaunchProfile;
    profiles: Record<string, LaunchProfile>;
    lastUsername?: string;
  };
}

export interface InstallResultPayload {
  versionId: string;
  downloadedFiles: number;
  skippedFiles: number;
  libraries: number;
  natives: number;
  assets: number;
  chain: string[];
}

export interface PackAnalyzePayload {
  filePath: string;
  analysis: {
    name: string;
    format: 'curseforge' | 'modrinth';
    minecraftVersion: string;
    loader: string;
    loaderVersion?: string;
    fileCount: number;
    requiredFileCount: number;
    packClass: string;
    recommended: LaunchProfile;
  };
}

export type WindowAction = 'minimize' | 'toggle-maximize' | 'close';

export interface QclApi {
  windowAction(action: WindowAction): void;
  isWindowMaximized(): Promise<boolean>;
  onWindowMaximized(callback: (maximized: boolean) => void): () => void;
  probe(): Promise<ProbePayload>;
  listInstances(): Promise<InstanceSummary[]>;
  preview(versionId: string, username?: string): Promise<LaunchPreview>;
  launch(versionId: string, username?: string): Promise<ActiveLaunchInfo>;
  stop(): Promise<boolean>;
  saveProfile(versionId: string, profile: LaunchProfile): Promise<void>;
  resetProfile(versionId: string): Promise<void>;
  getConfig(): Promise<ConfigPayload>;
  setGameDir(gameDir: string): Promise<void>;
  pickGameDir(): Promise<string | null>;
  pickBackground(): Promise<string | null>;
  listBackgroundScreenshots(): Promise<GameScreenshot[]>;
  chooseBackgroundScreenshot(sourcePath: string): Promise<string | null>;
  saveDefaults(profile: LaunchProfile | undefined): Promise<void>;
  install(versionId: string): Promise<InstallResultPayload>;
  pickAndAnalyzePack(): Promise<PackAnalyzePayload | null>;
  marketSearch(input: MarketSearchInput): Promise<MarketSearchResult>;
  marketProject(idOrSlug: string): Promise<MarketProject>;
  marketVersions(projectId: string, instanceId?: string, projectType?: string): Promise<MarketVersion[]>;
  marketInstall(input: { projectId: string; instanceId: string; versionId?: string }): Promise<ResourceInstallResult>;
  minecraftVersions(): Promise<MinecraftVersionSummary[]>;
  onLog(callback: (event: LaunchLogEvent) => void): () => void;
  onExit(callback: (event: LaunchExitEvent) => void): () => void;
  onInstallProgress(callback: (progress: InstallProgress) => void): () => void;
  onInstancesChanged(callback: () => void): () => void;
}
