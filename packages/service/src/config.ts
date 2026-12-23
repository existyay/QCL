import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LaunchProfile } from '@qcl/tuning';

export interface QclConfigFile {
  version: 1;
  gameDir: string;
  defaults?: LaunchProfile;
  profiles: Record<string, LaunchProfile>;
  lastUsername?: string;
}

export interface DefaultPathOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

/** 启动器数据目录（配置、调优档案、CDS 归档、日志）。 */
export function defaultDataDir(options: DefaultPathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  if (platform === 'win32') {
    const appData = env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'QCL');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'QCL');
  }
  const xdg = env.XDG_DATA_HOME ?? path.join(home, '.local', 'share');
  return path.join(xdg, 'qcl-launcher');
}

/** 默认 .minecraft 目录。 */
export function defaultGameDir(options: DefaultPathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  if (platform === 'win32') {
    const appData = env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    return path.join(appData, '.minecraft');
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'minecraft');
  }
  return path.join(home, '.minecraft');
}

export function createDefaultConfig(options: DefaultPathOptions = {}): QclConfigFile {
  return {
    version: 1,
    gameDir: defaultGameDir(options),
    profiles: {},
  };
}

export function configPath(dataDir: string): string {
  return path.join(dataDir, 'settings.json');
}

/** 读取配置；文件不存在或损坏时返回默认配置（并尽量保留可解析的部分）。 */
export function loadConfig(dataDir: string, options: DefaultPathOptions = {}): QclConfigFile {
  const fallback = createDefaultConfig(options);
  let text: string;
  try {
    text = fs.readFileSync(configPath(dataDir), 'utf8');
  } catch {
    return fallback;
  }
  try {
    const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback;
    const obj = raw as Partial<QclConfigFile>;
    const profiles: Record<string, LaunchProfile> = {};
    if (obj.profiles && typeof obj.profiles === 'object' && !Array.isArray(obj.profiles)) {
      for (const [key, value] of Object.entries(obj.profiles)) {
        if (value && typeof value === 'object' && !Array.isArray(value)) profiles[key] = value as LaunchProfile;
      }
    }
    const cfg: QclConfigFile = {
      version: 1,
      gameDir: typeof obj.gameDir === 'string' && obj.gameDir.trim() ? obj.gameDir : fallback.gameDir,
      profiles,
    };
    if (obj.defaults && typeof obj.defaults === 'object' && !Array.isArray(obj.defaults)) cfg.defaults = obj.defaults as LaunchProfile;
    if (typeof obj.lastUsername === 'string') cfg.lastUsername = obj.lastUsername;
    return cfg;
  } catch {
    return fallback;
  }
}

/** 原子写入配置（tmp + rename），避免崩溃时写坏 settings.json。 */
export function saveConfig(dataDir: string, config: QclConfigFile): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const target = configPath(dataDir);
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, target);
}
