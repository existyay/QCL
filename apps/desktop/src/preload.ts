import { contextBridge, ipcRenderer } from 'electron';
import type { InstallProgress } from '@qcl/core';
import type { LaunchExitEvent, LaunchLogEvent } from '@qcl/service';
import type { MarketProject, MarketSearchResult, MarketVersion } from '@qcl/market';
import type { LaunchProfile } from '@qcl/tuning';
import type { MarketSearchInput, QclApi, WindowAction } from '../shared/api';

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: QclApi = {
  windowAction: (action: WindowAction) => ipcRenderer.send('qcl:window-action', action),
  isWindowMaximized: () => ipcRenderer.invoke('qcl:window-maximized'),
  onWindowMaximized: (callback: (maximized: boolean) => void) => subscribe<boolean>('qcl:window-maximized-changed', callback),
  probe: () => ipcRenderer.invoke('qcl:probe'),
  listInstances: () => ipcRenderer.invoke('qcl:instances'),
  preview: (versionId: string, username?: string) => ipcRenderer.invoke('qcl:preview', { versionId, username }),
  launch: (versionId: string, username?: string) => ipcRenderer.invoke('qcl:launch', { versionId, username }),
  stop: () => ipcRenderer.invoke('qcl:stop'),
  saveProfile: (versionId: string, profile: LaunchProfile) => ipcRenderer.invoke('qcl:profile:save', { versionId, profile }),
  resetProfile: (versionId: string) => ipcRenderer.invoke('qcl:profile:reset', versionId),
  getConfig: () => ipcRenderer.invoke('qcl:config:get'),
  setGameDir: (gameDir: string) => ipcRenderer.invoke('qcl:config:set-game-dir', gameDir),
  pickGameDir: () => ipcRenderer.invoke('qcl:dialog:pick-game-dir'),
  pickBackground: () => ipcRenderer.invoke('qcl:dialog:pick-background'),
  listBackgroundScreenshots: () => ipcRenderer.invoke('qcl:background:screenshots'),
  chooseBackgroundScreenshot: (sourcePath: string) => ipcRenderer.invoke('qcl:background:choose-screenshot', sourcePath),
  saveDefaults: (profile?: LaunchProfile) => ipcRenderer.invoke('qcl:config:save-defaults', profile),
  install: (versionId: string) => ipcRenderer.invoke('qcl:install', versionId),
  pickAndAnalyzePack: () => ipcRenderer.invoke('qcl:pack:choose'),
  marketSearch: (input: MarketSearchInput): Promise<MarketSearchResult> => ipcRenderer.invoke('qcl:market:search', input),
  marketProject: (idOrSlug: string): Promise<MarketProject> => ipcRenderer.invoke('qcl:market:project', idOrSlug),
  marketVersions: (projectId: string, instanceId?: string, projectType?: string): Promise<MarketVersion[]> =>
    ipcRenderer.invoke('qcl:market:versions', { projectId, instanceId, projectType }),
  marketInstall: (input) => ipcRenderer.invoke('qcl:market:install', input),
  minecraftVersions: () => ipcRenderer.invoke('qcl:minecraft:versions'),
  onLog: (callback: (event: LaunchLogEvent) => void) => subscribe<LaunchLogEvent>('qcl:log', callback),
  onExit: (callback: (event: LaunchExitEvent) => void) => subscribe<LaunchExitEvent>('qcl:exit', callback),
  onInstallProgress: (callback: (progress: InstallProgress) => void) =>
    subscribe<InstallProgress>('qcl:install-progress', callback),
  onInstancesChanged: (callback: () => void) => subscribe<null>('qcl:instances-changed', () => callback()),
};

contextBridge.exposeInMainWorld('qcl', api);
