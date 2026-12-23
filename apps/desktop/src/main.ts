import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, Menu, shell } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LaunchProfile } from '@qcl/tuning';
import { QclService } from '@qcl/service';
import type { InstallProgress } from '@qcl/core';
import type { GameScreenshot } from '../shared/api';

const isSmoke = process.argv.includes('--smoke');
// 主进程由 esbuild 打包为 CJS，直接使用 Node 的 __dirname（不能用 import.meta.url）
const applicationDir = __dirname;

app.setName('QCL');
if (process.platform === 'win32') app.setAppUserModelId('dev.qcl.launcher');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let mainWindow: BrowserWindow | null = null;
const service = new QclService();
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif']);
let captureTimer: NodeJS.Timeout | null = null;

async function storeBackground(source: string, restrictToAppDirs: boolean): Promise<string> {
  const resolved = path.resolve(source);
  if (restrictToAppDirs) {
    const roots = [path.resolve(service.gameDir), path.resolve(service.dataDir)];
    if (!roots.some((root) => resolved.startsWith(`${root}${path.sep}`))) throw new Error('无效的截图路径');
  }
  const extension = path.extname(resolved).toLowerCase() || '.png';
  if (!IMAGE_EXTENSIONS.has(extension)) throw new Error('不支持的图片格式');
  await fs.mkdir(service.dataDir, { recursive: true });
  const entries = await fs.readdir(service.dataDir);
  await Promise.all(
    entries
      .filter((name) => name.startsWith('background-') || name === 'background.png' || name === 'background.jpg')
      .map((name) => fs.rm(path.join(service.dataDir, name)).catch(() => undefined)),
  );
  const target = path.join(service.dataDir, `background-${Date.now()}${extension}`);
  await fs.copyFile(resolved, target);
  return pathToFileURL(target).href;
}

async function listBackgroundScreenshots(): Promise<GameScreenshot[]> {
  const items: GameScreenshot[] = [];
  async function scan(dir: string, source: GameScreenshot['source']): Promise<void> {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const extension = path.extname(entry.name).toLowerCase();
        if (!IMAGE_EXTENSIONS.has(extension)) continue;
        const file = path.join(dir, entry.name);
        try {
          const stat = await fs.stat(file);
          items.push({ path: file, url: pathToFileURL(file).href, name: entry.name, source, modifiedAt: stat.mtimeMs });
        } catch {
          // 文件可能在扫描期间被移除
        }
      }
    } catch {
      // 目录不存在时忽略
    }
  }

  await scan(path.join(service.dataDir, 'captures'), 'capture');
  await scan(path.join(service.gameDir, 'screenshots'), 'screenshots');
  try {
    const versionsDir = path.join(service.gameDir, 'versions');
    const versions = await fs.readdir(versionsDir, { withFileTypes: true });
    for (const version of versions) {
      if (version.isDirectory()) await scan(path.join(versionsDir, version.name, 'screenshots'), 'version');
    }
  } catch {
    // versions 目录不存在时忽略
  }

  return items.sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, 80);
}

async function captureGameWindow(): Promise<void> {
  try {
    const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1280, height: 720 } });
    const gameWindow = sources.find((source) => /minecraft/i.test(source.name));
    if (!gameWindow || gameWindow.thumbnail.isEmpty()) return;
    const dir = path.join(service.dataDir, 'captures');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'last-game.png'), gameWindow.thumbnail.toPNG());
  } catch {
    // 无捕获权限或窗口不存在时忽略
  }
}

function startGameCapture(): void {
  if (captureTimer) return;
  void captureGameWindow();
  captureTimer = setInterval(() => void captureGameWindow(), 15_000);
  captureTimer.unref?.();
}

function stopGameCapture(): void {
  if (!captureTimer) return;
  clearInterval(captureTimer);
  captureTimer = null;
}

function ensureVersionId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 200) {
    throw new Error('无效的版本 id');
  }
  return value;
}

function ensureProfile(value: unknown): LaunchProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的调优档案');
  return value as LaunchProfile;
}

function registerIpc(): void {
  ipcMain.on('qcl:window-action', (_event, action: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (action === 'minimize') mainWindow.minimize();
    else if (action === 'toggle-maximize') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    } else if (action === 'close') mainWindow.close();
  });

  ipcMain.handle('qcl:window-maximized', () => mainWindow?.isMaximized() ?? false);

  ipcMain.handle('qcl:probe', async () => {
    const probe = await service.getProbe();
    const java = await service.getRuntimes();
    return { probe, java, paths: { dataDir: service.dataDir, gameDir: service.gameDir } };
  });

  ipcMain.handle('qcl:instances', () => service.listInstances());

  ipcMain.handle('qcl:preview', async (_event, args: { versionId?: unknown; username?: unknown }) => {
    const versionId = ensureVersionId(args?.versionId);
    const username = typeof args?.username === 'string' && args.username.trim() ? args.username.trim() : undefined;
    return service.previewLaunch(versionId, username);
  });

  ipcMain.handle('qcl:launch', async (_event, args: { versionId?: unknown; username?: unknown }) => {
    const versionId = ensureVersionId(args?.versionId);
    const username = typeof args?.username === 'string' && args.username.trim() ? args.username.trim() : undefined;
    const info = await service.launch(versionId, username);
    startGameCapture();
    return info;
  });

  ipcMain.handle('qcl:stop', () => service.stop());

  ipcMain.handle('qcl:profile:save', (_event, args: { versionId?: unknown; profile?: unknown }) => {
    const versionId = ensureVersionId(args?.versionId);
    service.saveVersionProfile(versionId, ensureProfile(args?.profile));
    return true;
  });

  ipcMain.handle('qcl:profile:reset', (_event, versionId: unknown) => {
    service.resetVersionProfile(ensureVersionId(versionId));
    return true;
  });

  ipcMain.handle('qcl:config:get', () => service.getConfigSnapshot());

  ipcMain.handle('qcl:config:set-game-dir', (_event, gameDir: unknown) => {
    if (typeof gameDir !== 'string' || gameDir.trim().length === 0) throw new Error('无效的游戏目录');
    service.setGameDir(gameDir);
    return true;
  });

  ipcMain.handle('qcl:dialog:pick-game-dir', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择 .minecraft 目录',
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    const dir = result.filePaths[0]!;
    service.setGameDir(dir);
    return dir;
  });

  ipcMain.handle('qcl:dialog:pick-background', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择背景图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    return storeBackground(result.filePaths[0]!, false);
  });

  ipcMain.handle('qcl:background:screenshots', () => listBackgroundScreenshots());

  ipcMain.handle('qcl:background:choose-screenshot', async (_event, sourcePath: unknown) => {
    if (typeof sourcePath !== 'string' || !sourcePath.trim()) throw new Error('无效的截图路径');
    return storeBackground(sourcePath, true);
  });

  ipcMain.handle('qcl:config:save-defaults', (_event, profile: unknown) => {
    service.saveDefaults(profile === undefined || profile === null ? undefined : ensureProfile(profile));
    return true;
  });

  ipcMain.handle('qcl:install', async (_event, versionId: unknown) => {
    const id = ensureVersionId(versionId).trim();
    return service.install(id);
  });

  ipcMain.handle('qcl:pack:choose', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择整合包描述文件（manifest.json / modrinth.index.json）',
      properties: ['openFile'],
      filters: [{ name: '整合包描述文件', extensions: ['json'] }],
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0]!;
    return { filePath, analysis: service.analyzePackFile(filePath) };
  });

  ipcMain.handle('qcl:market:search', (_event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的资源搜索参数');
    const parsed = input as Record<string, unknown>;
    const type = parsed.type;
    if (type !== undefined && type !== 'mod' && type !== 'resourcepack' && type !== 'shader') {
      throw new Error('无效的资源类型');
    }
    const search: { query?: string; type?: 'mod' | 'resourcepack' | 'shader'; instanceId?: string; offset?: number; limit?: number; sort?: 'relevance' | 'downloads' | 'follows' | 'newest' | 'updated' } = {};
    if (typeof parsed.query === 'string') search.query = parsed.query;
    if (type === 'mod' || type === 'resourcepack' || type === 'shader') search.type = type;
    if (typeof parsed.instanceId === 'string') search.instanceId = parsed.instanceId;
    if (typeof parsed.offset === 'number') search.offset = parsed.offset;
    if (typeof parsed.limit === 'number') search.limit = parsed.limit;
    if (parsed.sort === 'relevance' || parsed.sort === 'downloads' || parsed.sort === 'follows' || parsed.sort === 'newest' || parsed.sort === 'updated') {
      search.sort = parsed.sort;
    }
    return service.searchMarket(search);
  });

  ipcMain.handle('qcl:market:project', (_event, idOrSlug: unknown) => {
    if (typeof idOrSlug !== 'string' || !idOrSlug.trim()) throw new Error('无效的项目 id');
    return service.marketProject(idOrSlug.trim());
  });

  ipcMain.handle('qcl:market:versions', (_event, args: { projectId?: unknown; instanceId?: unknown; projectType?: unknown }) => {
    const projectId = ensureVersionId(args?.projectId);
    const instanceId = typeof args?.instanceId === 'string' && args.instanceId ? args.instanceId : undefined;
    const projectType = typeof args?.projectType === 'string' && args.projectType ? args.projectType : undefined;
    return service.marketVersions(projectId, instanceId, projectType);
  });

  ipcMain.handle('qcl:market:install', (_event, args: { projectId?: unknown; instanceId?: unknown; versionId?: unknown }) => {
    const projectId = ensureVersionId(args?.projectId);
    const instanceId = ensureVersionId(args?.instanceId);
    const versionId = typeof args?.versionId === 'string' && args.versionId ? args.versionId : undefined;
    return service.installResource({ projectId, instanceId, ...(versionId ? { versionId } : {}) });
  });

  ipcMain.handle('qcl:minecraft:versions', () => service.listMinecraftVersions());
}

function broadcast(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function wireServiceEvents(): void {
  service.on('log', (event) => broadcast('qcl:log', event));
  service.on('exit', (event) => {
    void captureGameWindow().finally(stopGameCapture);
    broadcast('qcl:exit', event);
  });
  service.on('install-progress', (progress: InstallProgress) => broadcast('qcl:install-progress', progress));
  service.on('instances-changed', () => broadcast('qcl:instances-changed', null));
  service.on('config-changed', () => broadcast('qcl:instances-changed', null));
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1120,
    minHeight: 720,
    show: false,
    transparent: true,
    hasShadow: false,
    frame: false,
    thickFrame: true,
    backgroundColor: '#00000000',
    title: 'QCL',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(applicationDir, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    if (!isSmoke) win.show();
  });
  win.on('maximize', () => {
    if (!win.isDestroyed()) win.webContents.send('qcl:window-maximized-changed', true);
  });
  win.on('unmaximize', () => {
    if (!win.isDestroyed()) win.webContents.send('qcl:window-maximized-changed', false);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  const devUrl = process.env.QCL_DEV_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(applicationDir, 'renderer', 'index.html'));
  }
  return win;
}

if (gotLock) {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    registerIpc();
    wireServiceEvents();
    mainWindow = createWindow();

    if (isSmoke) {
      const fail = (reason: string): void => {
        console.error(`SMOKE_FAIL ${reason}`);
        app.exit(1);
      };
      mainWindow.webContents.once('did-fail-load', (_event, code, desc) => fail(`load ${code} ${desc}`));
      mainWindow.webContents.once('did-finish-load', () => {
        void (async () => {
          try {
            const probe = await service.getProbe();
            const instances = await service.listInstances();
            const title = mainWindow?.webContents.getTitle() ?? '';
            console.log(
              `SMOKE_OK title="${title}" os=${probe.os} cores=${probe.logicalCores} ramMb=${probe.totalRamMb} instances=${instances.length} gameDir=${service.gameDir}`,
            );
            app.exit(0);
          } catch (err) {
            console.error(`SMOKE_FAIL ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
            app.exit(1);
          }
        })();
      });
      setTimeout(() => {
        console.error('SMOKE_FAIL timeout');
        app.exit(2);
      }, 30_000).unref();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => {
    stopGameCapture();
  });
}
