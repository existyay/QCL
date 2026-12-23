import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import {
  LauncherError,
  MOJANG_MANIFEST_URL,
  assembleLaunchArgs,
  assertDownloadSuccess,
  buildArguments,
  clientJarPath,
  defaultRuleContext,
  downloadAll,
  extractNatives,
  formatCommandLine,
  installVersion,
  loadVersion,
  nativesDir,
  offlineAuth,
  redactArgs,
  resolveLibraries,
  spawnJava,
  versionDir,
  type AuthProfile,
  type InstallProgress,
  type JavaProcessHandle,
  type LibraryResolution,
  type LoadedVersion,
  type VersionJson,
} from '@qcl/core';
import {
  applyProcessTuning,
  cdsArchivePath,
  chooseRuntime,
  classifyPack,
  detectJava,
  discoverRuntimes,
  linuxAffinityPrefix,
  planTuning,
  probeSystem,
  requiredJavaMajor,
  resolveProfile,
  type JavaInfo,
  type LaunchProfile,
  type LoaderKind,
  type PackClass,
  type ResolvedProfile,
  type SystemProbe,
  type TuningPlan,
} from '@qcl/tuning';
import { analyzePack, detectLoaderFromVersion, scanModsDir, type PackAnalysis } from '@qcl/pack';
import {
  MarketClient,
  type MarketApi,
  type MarketFile,
  type MarketProject,
  type MarketSearchParams,
  type MarketSearchResult,
  type MarketSort,
  type MarketVersion,
  type ResourceType,
} from '@qcl/market';
import { loadConfig, saveConfig, defaultDataDir, type QclConfigFile } from './config';

export interface InstanceSummary {
  id: string;
  error?: string;
  type?: string;
  mainClass?: string;
  inheritsFrom?: string;
  releaseTime?: string;
  /** 从继承链根版本提取的 Minecraft 版本号（用于资源市场筛选） */
  minecraftVersion?: string;
  loader: LoaderKind;
  loaderVersion?: string;
  javaMajor: number;
  modCount: number;
  modJarCount: number;
  modBytes: number;
  modsDir?: string;
  packClass: PackClass;
  hasProfile: boolean;
  profile?: LaunchProfile;
  resolvedJarVersion?: string;
  chain?: string[];
}

export interface LaunchPreview {
  versionId: string;
  loader: LoaderKind;
  modCount: number;
  java: { path: string; major: number; vendor: string; fullVersion: string; is64Bit: boolean };
  profile: ResolvedProfile;
  plan: TuningPlan;
  args: string[];
  commandLine: string;
  cdsArchiveFile: string;
  cdsArchiveExists: boolean;
  warnings: string[];
}

export interface ActiveLaunchInfo {
  versionId: string;
  pid?: number;
  startedAt: number;
  logFile: string;
  commandLine: string;
  heapMb: number;
  gcKind: string;
  loader: LoaderKind;
  modCount: number;
  warnings: string[];
}

export interface LaunchLogEvent {
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

export interface MarketSearchInput {
  query?: string;
  type?: ResourceType;
  instanceId?: string;
  offset?: number;
  limit?: number;
  sort?: MarketSort;
}

export interface InstalledResource {
  projectId: string;
  versionId: string;
  title: string;
  filename: string;
  path: string;
  /** true 表示作为必需依赖自动安装 */
  dependency: boolean;
}

export interface ResourceInstallResult {
  installed: InstalledResource[];
  warnings: string[];
  destination: string;
}

export interface MinecraftVersionSummary {
  id: string;
  type: string;
  releaseTime?: string;
}

export interface LaunchExitEvent {
  versionId: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: string;
  killedByLauncher: boolean;
  startedAt: number;
  durationMs: number;
  logFile: string;
}

interface PreparedLaunch {
  versionId: string;
  version: LoadedVersion;
  java: JavaInfo;
  profile: ResolvedProfile;
  plan: TuningPlan;
  args: string[];
  commandLine: string;
  nativesDir: string;
  assetsDir: string;
  cdsArchiveFile: string;
  cdsArchiveExists: boolean;
  auth: AuthProfile;
  probe: SystemProbe;
  libs: LibraryResolution;
  classpath: string[];
  loader: LoaderKind;
  modCount: number;
  warnings: string[];
}

interface ActiveLaunch {
  handle: JavaProcessHandle;
  info: ActiveLaunchInfo;
  logStream: fs.WriteStream;
  prepared: PreparedLaunch;
}

const MAX_RECENT_LOG = 256 * 1024;

function samePath(a: string, b: string): boolean {
  const na = path.resolve(a);
  const nb = path.resolve(b);
  if (process.platform === 'win32') return na.toLowerCase() === nb.toLowerCase();
  return na === nb;
}

function safeFileToken(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 64) || 'version';
}

function timestampToken(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/**
 * 启动器服务层：被 Electron 主进程 IPC 与 CLI 共用。
 * 事件：
 *  - 'log' (LaunchLogEvent)
 *  - 'exit' (LaunchExitEvent)
 *  - 'install-progress' (InstallProgress)
 *  - 'instances-changed'
 *  - 'config-changed'
 */
export class QclService extends EventEmitter {
  readonly dataDir: string;
  private config: QclConfigFile;
  private probePromise?: Promise<SystemProbe>;
  private runtimesPromise?: Promise<JavaInfo[]>;
  private active?: ActiveLaunch;
  private recentLog = '';
  private installInProgress = false;
  readonly market: MarketApi;
  private manifestCache?: { at: number; versions: MinecraftVersionSummary[] };

  constructor(options: {
    dataDir?: string;
    gameDir?: string;
    market?: MarketApi;
    marketBaseUrl?: string;
  } = {}) {
    super();
    const dataDir = options.dataDir ?? process.env.QCL_DATA_DIR ?? defaultDataDir();
    const gameDir = options.gameDir ?? process.env.QCL_GAME_DIR;
    this.dataDir = path.resolve(dataDir);
    this.config = loadConfig(this.dataDir);
    if (gameDir) this.config.gameDir = path.resolve(gameDir);
    this.market = options.market ?? new MarketClient(options.marketBaseUrl ? { baseUrl: options.marketBaseUrl } : {});
  }

  get gameDir(): string {
    return this.config.gameDir;
  }

  getConfigSnapshot(): { dataDir: string; gameDir: string; config: QclConfigFile } {
    return { dataDir: this.dataDir, gameDir: this.gameDir, config: structuredClone(this.config) };
  }

  private persist(): void {
    saveConfig(this.dataDir, this.config);
  }

  async getProbe(): Promise<SystemProbe> {
    if (!this.probePromise) this.probePromise = probeSystem();
    return this.probePromise;
  }

  async getRuntimes(extraPaths: string[] = []): Promise<JavaInfo[]> {
    if (!this.runtimesPromise) {
      this.runtimesPromise = discoverRuntimes({ dataDir: this.dataDir, extraPaths, probeShenandoah: true }).then((r) => r.runtimes);
      this.runtimesPromise.catch(() => {
        this.runtimesPromise = undefined;
      });
    }
    const runtimes = await this.runtimesPromise;
    // profile 里新指定的 javaPath 可能不在缓存里：现场探测并并入
    const missing = extraPaths.filter((p) => fs.existsSync(p) && !runtimes.some((r) => samePath(r.path, p)));
    for (const exe of missing) {
      try {
        const info = await detectJava(exe, { probeShenandoah: true });
        runtimes.push(info);
      } catch {
        // 无效的 override 路径留给 chooseRuntime 给出“不可用”的明确错误
      }
    }
    return runtimes;
  }

  refreshRuntimes(): void {
    this.runtimesPromise = undefined;
  }

  private async resolveJava(version: VersionJson, profile: ResolvedProfile): Promise<{ java: JavaInfo; warning?: string }> {
    const required = requiredJavaMajor(version.javaVersion);
    const runtimes = await this.getRuntimes(profile.javaPath ? [profile.javaPath] : []);
    const choice = chooseRuntime(runtimes, required, profile.javaPath ? { javaPathOverride: profile.javaPath } : {});
    if (!choice.runtime) {
      throw new LauncherError(choice.error ?? `缺少 Java ${required}+`, 'JAVA_NOT_FOUND');
    }
    return choice.warning ? { java: choice.runtime, warning: choice.warning } : { java: choice.runtime };
  }

  private modsDirFor(versionId: string): { dir: string; local: boolean } {
    const localDir = path.join(versionDir(this.gameDir, versionId), 'mods');
    try {
      if (fs.statSync(localDir).isDirectory()) return { dir: localDir, local: true };
    } catch {
      // 不存在版本隔离目录
    }
    return { dir: path.join(this.gameDir, 'mods'), local: false };
  }

  /** 兼容目录名与 JSON 文件名不一致的实例：优先 <id>.json，否则取目录内第一个 .json。 */
  private versionJsonFile(versionId: string): string | undefined {
    const dir = path.join(this.gameDir, 'versions', versionId);
    try {
      const files = fs.readdirSync(dir);
      const preferred = `${versionId}.json`;
      if (files.includes(preferred)) return path.join(dir, preferred);
      const first = files.find((file) => file.endsWith('.json'));
      return first ? path.join(dir, first) : undefined;
    } catch {
      return undefined;
    }
  }

  async listInstances(): Promise<InstanceSummary[]> {
    const versionsDir = path.join(this.gameDir, 'versions');
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(versionsDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    } catch {
      return [];
    }
    const out: InstanceSummary[] = [];
    for (const entry of entries) {
      const id = entry.name;
      const jsonFile = this.versionJsonFile(id);
      if (!jsonFile) continue;
      const savedProfile = this.config.profiles[id];
      try {
        const loaded = await loadVersion(this.gameDir, id, { versionJsonPathOverride: jsonFile });
        const v = loaded.version;
        const detection = detectLoaderFromVersion({
          id: v.id,
          mainClass: v.mainClass,
          libraries: v.libraries,
          inheritsFrom: id,
        });
        const mods = this.modsDirFor(id);
        const scan = scanModsDir(mods.dir);
        const loader = savedProfile?.loader ?? detection.loader;
        const modCount = savedProfile?.modCount ?? scan.jarCount;
        const item: InstanceSummary = {
          id,
          loader,
          javaMajor: requiredJavaMajor(v.javaVersion),
          modCount,
          modJarCount: scan.jarCount,
          modBytes: scan.totalBytes,
          modsDir: mods.dir,
          packClass: classifyPack(loader, modCount, savedProfile?.packProfile),
          hasProfile: !!savedProfile,
          resolvedJarVersion: v.resolvedJarVersion,
          chain: loaded.chain,
        };
        if (detection.loaderVersion) item.loaderVersion = detection.loaderVersion;
        const rootVersion = loaded.chain[loaded.chain.length - 1] ?? v.id;
        const minecraftVersion = extractMinecraftVersion(rootVersion, v.id, v.assets);
        if (minecraftVersion) item.minecraftVersion = minecraftVersion;
        if (v.type) item.type = v.type;
        if (v.mainClass) item.mainClass = v.mainClass;
        if (v.inheritsFrom) item.inheritsFrom = v.inheritsFrom;
        if (v.releaseTime) item.releaseTime = v.releaseTime;
        if (savedProfile) item.profile = savedProfile;
        out.push(item);
      } catch (err) {
        out.push({
          id,
          error: err instanceof Error ? err.message : String(err),
          loader: 'unknown',
          javaMajor: 8,
          modCount: 0,
          modJarCount: 0,
          modBytes: 0,
          packClass: 'vanilla',
          hasProfile: !!savedProfile,
        });
      }
    }
    out.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    return out;
  }

  async getInstance(versionId: string): Promise<InstanceSummary> {
    const all = await this.listInstances();
    const found = all.find((i) => i.id === versionId);
    if (!found) throw new LauncherError(`找不到版本 ${versionId}（${path.join(this.gameDir, 'versions')} 下没有对应 JSON）`, 'VERSION_MISSING');
    if (found.error) throw new LauncherError(`版本 ${versionId} 无法解析：${found.error}`, 'VERSION_UNREADABLE');
    return found;
  }

  private async prepare(versionId: string, username?: string): Promise<PreparedLaunch> {
    const jsonFile = this.versionJsonFile(versionId);
    const loaded = await loadVersion(
      this.gameDir,
      versionId,
      jsonFile ? { versionJsonPathOverride: jsonFile } : {},
    );
    const version = loaded.version;
    if (!version.mainClass) {
      throw new LauncherError(`版本 ${versionId} 缺少 mainClass，无法启动`, 'VERSION_NO_MAIN_CLASS');
    }
    const ruleCtx = defaultRuleContext();
    const libs = resolveLibraries(version.libraries, ruleCtx);
    const libraryDir = path.join(this.gameDir, 'libraries');
    const clientJar = clientJarPath(this.gameDir, version.resolvedJarVersion ?? versionId);
    const classpath = [...libs.classpath.map((a) => path.join(libraryDir, a.path)), clientJar];

    const detection = detectLoaderFromVersion({ id: version.id, mainClass: version.mainClass, libraries: version.libraries });
    const scan = scanModsDir(this.modsDirFor(versionId).dir);
    const profile = resolveProfile(this.config.defaults, this.config.profiles[versionId]);
    // 档案里显式写的 loader/modCount 优先；否则用扫描结果
    const loader = profile.loader ?? detection.loader;
    const modCount = profile.modCount ?? scan.jarCount;

    const probe = await this.getProbe();
    const { java, warning: javaWarning } = await this.resolveJava(version, profile);
    const cdsFile = cdsArchivePath(this.dataDir, versionId, java.major, loader);
    const cdsExists = fs.existsSync(cdsFile);
    const plan = planTuning({ probe, java, profile, loader, modCount, versionId, cdsArchiveFile: cdsFile, cdsArchiveExists: cdsExists });

    const auth = offlineAuth(username ?? this.config.lastUsername ?? 'Player');
    const assetsDir = path.join(this.gameDir, 'assets');
    const natives = nativesDir(this.gameDir, versionId);
    const logCfgFile = version.logging?.client?.file;
    let log4jConfigPath: string | undefined;
    if (logCfgFile) {
      const candidate = path.join(assetsDir, 'log_configs', logCfgFile.id);
      if (fs.existsSync(candidate)) log4jConfigPath = candidate;
    }
    const resolution = profile.game.width && profile.game.height ? { width: profile.game.width, height: profile.game.height } : undefined;
    const built = buildArguments({
      version,
      gameDir: this.gameDir,
      assetsDir,
      nativesDir: natives,
      classpath,
      libraryDirectory: libraryDir,
      auth,
      ...(resolution ? { resolution } : {}),
      launcherName: 'QCL',
      launcherVersion: '1.0.0',
      ...(log4jConfigPath ? { log4jConfigPath } : {}),
      primaryJar: clientJar,
      ruleContext: ruleCtx,
    });
    const gameArgs = [...built.gameArgs];
    if (profile.game.fullscreen && !gameArgs.includes('--fullscreen')) gameArgs.push('--fullscreen');
    for (const extra of profile.game.extraArgs) {
      const token = extra.trim();
      if (token) gameArgs.push(token);
    }
    const args = assembleLaunchArgs({
      versionJvmArgs: built.jvmArgs,
      tuningJvmArgs: plan.flags.flags,
      mainClass: version.mainClass,
      gameArgs,
      classpath,
    });
    const argsMasked = redactArgs(args, [auth.accessToken]);
    const warnings = [...plan.warnings];
    if (javaWarning) warnings.unshift(javaWarning);
    return {
      versionId,
      version: loaded,
      java,
      profile,
      plan,
      args,
      commandLine: formatCommandLine(java.path, argsMasked),
      nativesDir: natives,
      assetsDir,
      cdsArchiveFile: cdsFile,
      cdsArchiveExists: cdsExists,
      auth,
      probe,
      libs,
      classpath,
      loader,
      modCount,
      warnings,
    };
  }

  /** 预演启动：生成完整调优计划与（脱敏后的）命令行，不启动进程、不要求游戏文件完整存在。 */
  async previewLaunch(versionId: string, username?: string): Promise<LaunchPreview> {
    const p = await this.prepare(versionId, username);
    return {
      versionId,
      loader: p.loader,
      modCount: p.modCount,
      java: { path: p.java.path, major: p.java.major, vendor: p.java.vendor, fullVersion: p.java.fullVersion, is64Bit: p.java.is64Bit },
      profile: p.profile,
      plan: p.plan,
      args: redactArgs(p.args, [p.auth.accessToken]),
      commandLine: p.commandLine,
      cdsArchiveFile: p.cdsArchiveFile,
      cdsArchiveExists: p.cdsArchiveExists,
      warnings: p.warnings,
    };
  }

  getActiveLaunch(): ActiveLaunchInfo | undefined {
    if (!this.active) return undefined;
    return { ...this.active.info, warnings: [...this.active.info.warnings] };
  }

  getRecentLogs(): string {
    return this.recentLog;
  }

  private handleOutput(stream: 'stdout' | 'stderr' | 'system', text: string): void {
    if (!text) return;
    this.active?.logStream.write(text);
    this.recentLog += text;
    if (this.recentLog.length > MAX_RECENT_LOG) this.recentLog = this.recentLog.slice(-MAX_RECENT_LOG);
    const event: LaunchLogEvent = { stream, text };
    this.emit('log', event);
  }

  private pushSystemLine(line: string): void {
    this.handleOutput('system', `${line}\n`);
  }

  async launch(versionId: string, username?: string): Promise<ActiveLaunchInfo> {
    if (this.active) {
      throw new LauncherError(`已有实例正在运行（${this.active.info.versionId}，PID ${this.active.info.pid ?? '?'}），请先关闭后再启动。`, 'LAUNCH_BUSY');
    }
    const prepared = await this.prepare(versionId, username);
    const { profile, probe, java, plan } = prepared;

    const missingFiles = prepared.classpath.filter((file) => !fs.existsSync(file));
    if (missingFiles.length > 0) {
      const previewList = missingFiles.slice(0, 3).join('、');
      throw new LauncherError(
        `有 ${missingFiles.length} 个 classpath 文件缺失（${previewList}${missingFiles.length > 3 ? ' 等' : ''}）。请先安装该版本及其依赖库后再启动。`,
        'CLASSPATH_FILES_MISSING',
      );
    }

    fs.mkdirSync(this.gameDir, { recursive: true });
    fs.mkdirSync(prepared.assetsDir, { recursive: true });
    const libraryDir = path.join(this.gameDir, 'libraries');
    const nativeJars = prepared.libs.nativeJars.map((j) => ({ ...j, path: path.join(libraryDir, j.path) }));
    if (nativeJars.length > 0) {
      extractNatives(nativeJars, prepared.nativesDir);
    } else {
      fs.mkdirSync(prepared.nativesDir, { recursive: true });
    }

    const env: NodeJS.ProcessEnv = { ...process.env, ...profile.game.env };
    const affinity = linuxAffinityPrefix(profile.cpu, probe);
    let spawnPath = java.path;
    let spawnArgs = [...prepared.args];
    if (affinity.tasksetPrefix.length > 0 && affinity.tasksetPrefix[0]) {
      // Linux：taskset 前缀必须包在 java 可执行文件之前
      spawnPath = affinity.tasksetPrefix[0];
      spawnArgs = [...affinity.tasksetPrefix.slice(1), java.path, ...prepared.args];
    }

    const startedAt = Date.now();
    const logDir = path.join(this.dataDir, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, `${safeFileToken(versionId)}-${timestampToken(startedAt)}.log`);
    // 先同步创建日志文件，保证 launch() 返回时日志路径已存在（WriteStream 的 open 是异步的）
    fs.writeFileSync(logFile, '', 'utf8');
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    const warnings = [...prepared.warnings, ...affinity.selection.warnings];

    const info: ActiveLaunchInfo = {
      versionId,
      startedAt,
      logFile,
      commandLine: prepared.commandLine,
      heapMb: plan.heapMb,
      gcKind: plan.gcKind,
      loader: prepared.loader,
      modCount: prepared.modCount,
      warnings,
    };

    this.recentLog = '';
    let handle: JavaProcessHandle;
    try {
      handle = spawnJava({
        javaPath: spawnPath,
        args: spawnArgs,
        cwd: this.gameDir,
        env,
        onStdout: (text) => this.handleOutput('stdout', text),
        onStderr: (text) => this.handleOutput('stderr', text),
      });
    } catch (err) {
      logStream.end();
      throw err;
    }
    info.pid = handle.pid;
    this.active = { handle, info, logStream, prepared };
    this.pushSystemLine(`[QCL] 启动 ${versionId}：Java ${java.major}（${java.path}），堆 ${plan.heapMb} MB，GC ${plan.gcKind}，加载器 ${prepared.loader}，mod ${prepared.modCount}`);
    this.pushSystemLine(`[QCL] 命令：${prepared.commandLine}`);

    void applyProcessTuning(handle.pid, profile.cpu, probe).then((res) => {
      for (const a of res.applied) this.pushSystemLine(`[QCL] 已应用进程调优：${a}`);
      for (const w of res.warnings) this.pushSystemLine(`[QCL] 进程调优提示：${w}`);
    });

    void handle.exit.then((exit) => {
      const active = this.active;
      if (!active) return;
      this.active = undefined;
      this.pushSystemLine(
        exit.error
          ? `[QCL] Java 进程启动失败：${exit.error}`
          : `[QCL] 游戏进程退出：code=${exit.code ?? 'null'} signal=${exit.signal ?? 'null'}${handle.killedByLauncher ? '（由启动器终止）' : ''}`,
      );
      active.logStream.end();
      const event: LaunchExitEvent = {
        versionId: active.info.versionId,
        code: exit.code,
        signal: exit.signal,
        killedByLauncher: handle.killedByLauncher,
        startedAt: active.info.startedAt,
        durationMs: Date.now() - active.info.startedAt,
        logFile: active.info.logFile,
      };
      if (exit.error) event.error = exit.error;
      this.emit('exit', event);
    });

    if (username && username !== this.config.lastUsername) {
      this.config.lastUsername = authUsername(prepared.auth);
      this.persist();
    }
    return { ...info, warnings: [...info.warnings] };
  }

  stop(): boolean {
    if (!this.active) return false;
    return this.active.handle.stop();
  }

  // ---------- 资源市场（Modrinth）----------

  /** 从实例继承链根部提取 Minecraft 版本，并读取加载器，用于资源筛选。 */
  private async instanceContext(instanceId: string): Promise<{ gameVersion?: string; loader: LoaderKind; modsDir: string }> {
    const jsonFile = this.versionJsonFile(instanceId);
    const loaded = await loadVersion(this.gameDir, instanceId, jsonFile ? { versionJsonPathOverride: jsonFile } : {});
    const version = loaded.version;
    const detection = detectLoaderFromVersion({ id: version.id, mainClass: version.mainClass, libraries: version.libraries });
    const savedProfile = this.config.profiles[instanceId];
    const loader = savedProfile?.loader ?? (detection.loader === 'unknown' ? 'vanilla' : detection.loader);
    const root = loaded.chain[loaded.chain.length - 1] ?? version.id;
    const gameVersion = extractMinecraftVersion(root, version.id, version.assets);
    return {
      ...(gameVersion ? { gameVersion } : {}),
      loader,
      modsDir: this.modsDirFor(instanceId).dir,
    };
  }

  private async marketContext(instanceId?: string): Promise<{ gameVersion?: string; loader?: LoaderKind; modsDir: string }> {
    if (!instanceId) return { modsDir: path.join(this.gameDir, 'mods') };
    return this.instanceContext(instanceId);
  }

  async searchMarket(input: MarketSearchInput): Promise<MarketSearchResult> {
    const ctx = await this.marketContext(input.instanceId);
    const params: MarketSearchParams = {
      type: input.type ?? 'mod',
      ...(input.query !== undefined ? { query: input.query } : {}),
      ...(ctx.gameVersion ? { gameVersion: ctx.gameVersion } : {}),
      ...(ctx.loader ? { loader: ctx.loader } : {}),
      ...(input.offset !== undefined ? { offset: input.offset } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.sort !== undefined ? { sort: input.sort } : {}),
    };
    return this.market.search(params);
  }

  marketProject(idOrSlug: string): Promise<MarketProject> {
    return this.market.project(idOrSlug);
  }

  async marketVersions(projectId: string, instanceId?: string, projectType?: string): Promise<MarketVersion[]> {
    const ctx = await this.marketContext(instanceId);
    const includeLoader = projectType === undefined || projectType === 'mod';
    return this.market.versions(projectId, {
      ...(ctx.gameVersion ? { gameVersion: ctx.gameVersion } : {}),
      ...(includeLoader && ctx.loader ? { loader: ctx.loader } : {}),
    });
  }

  private marketDestination(projectType: string, modsDir: string): string {
    if (projectType === 'mod') return modsDir;
    if (projectType === 'resourcepack') return path.join(this.gameDir, 'resourcepacks');
    if (projectType === 'shader') return path.join(this.gameDir, 'shaderpacks');
    throw new LauncherError(`暂不支持安装 ${projectType} 类型的资源`, 'MARKET_UNSUPPORTED_TYPE');
  }

  private pickMarketFile(version: MarketVersion): MarketFile {
    const file = version.files.find((f) => f.primary) ?? version.files[0];
    if (!file) throw new LauncherError(`版本 ${version.versionNumber} 没有可下载文件`, 'MARKET_NO_FILE');
    return file;
  }

  /** 下载单个资源文件到目标目录（SHA-1 + 大小校验，原子落盘）。 */
  private async installMarketFile(
    project: MarketProject,
    version: MarketVersion,
    destination: string,
    installed: InstalledResource[],
    dependency: boolean,
  ): Promise<void> {
    const file = this.pickMarketFile(version);
    const filename = sanitizeMarketFilename(file.filename);
    fs.mkdirSync(destination, { recursive: true });
    const destPath = path.join(destination, filename);
    const report = await downloadAll(
      [
        {
          url: file.url,
          dest: destPath,
          ...(file.sha1 ? { sha1: file.sha1 } : {}),
          ...(file.size > 0 ? { size: file.size } : {}),
          label: `${project.title}: ${filename}`,
        },
      ],
      { concurrency: 1, retries: 2 },
    );
    assertDownloadSuccess(report);
    installed.push({
      projectId: project.id,
      versionId: version.id,
      title: project.title,
      filename,
      path: destPath,
      dependency,
    });
  }

  /** 自动安装必需的 Modrinth 依赖（最多 2 层、14 个文件），失败只警告不中断主文件安装。 */
  private async installMarketDependencies(
    version: MarketVersion,
    ctx: { gameVersion?: string; loader: LoaderKind; modsDir: string },
    installed: InstalledResource[],
    warnings: string[],
    visited: Set<string>,
    depth: number,
  ): Promise<void> {
    if (depth > 2) return;
    for (const dep of version.dependencies) {
      if (dep.dependencyType !== 'required' || !dep.projectId) continue;
      if (visited.has(dep.projectId)) continue;
      visited.add(dep.projectId);
      if (installed.length >= 14) {
        warnings.push('必需依赖超过 14 个，已停止自动安装；请手动补齐剩余依赖。');
        break;
      }
      try {
        const depProject = await this.market.project(dep.projectId);
        if (depProject.projectType !== 'mod') continue;
        let depVersion: MarketVersion | undefined;
        if (dep.versionId) {
          depVersion = await this.market.version(dep.versionId);
        } else {
          const versions = await this.market.versions(depProject.id, {
            ...(ctx.gameVersion ? { gameVersion: ctx.gameVersion } : {}),
            ...(ctx.loader ? { loader: ctx.loader } : {}),
          });
          depVersion = versions[0];
        }
        if (!depVersion) {
          warnings.push(`依赖 ${depProject.title} 没有匹配当前版本/加载器的文件，请手动选择。`);
          continue;
        }
        await this.installMarketFile(depProject, depVersion, ctx.modsDir, installed, true);
        await this.installMarketDependencies(depVersion, ctx, installed, warnings, visited, depth + 1);
      } catch (err) {
        warnings.push(`依赖安装失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  async installResource(input: { projectId: string; instanceId: string; versionId?: string }): Promise<ResourceInstallResult> {
    const project = await this.market.project(input.projectId);
    if (!['mod', 'resourcepack', 'shader'].includes(project.projectType)) {
      throw new LauncherError(`暂不支持安装 ${project.projectType} 类型；目前支持 mod、资源包与光影。`, 'MARKET_UNSUPPORTED_TYPE');
    }
    const ctx = await this.instanceContext(input.instanceId);
    let version: MarketVersion | undefined;
    if (input.versionId) {
      version = await this.market.version(input.versionId);
    } else {
      const versions = await this.market.versions(project.id, {
        ...(ctx.gameVersion ? { gameVersion: ctx.gameVersion } : {}),
        ...(project.projectType === 'mod' && ctx.loader ? { loader: ctx.loader } : {}),
      });
      version = versions[0];
    }
    if (!version) {
      throw new LauncherError(
        `没有找到与当前实例（${ctx.gameVersion ?? '未知版本'} / ${ctx.loader}）匹配的文件，请换一个项目或手动选择版本。`,
        'MARKET_NO_COMPATIBLE_VERSION',
      );
    }
    const destination = this.marketDestination(project.projectType, ctx.modsDir);
    const installed: InstalledResource[] = [];
    const warnings: string[] = [];
    if (project.projectType === 'mod' && ctx.loader === 'vanilla') {
      warnings.push('当前实例没有检测到模组加载器，安装的 mod 不会生效。请先安装 Fabric / Forge / NeoForge 版本。');
    }
    await this.installMarketFile(project, version, destination, installed, false);
    if (project.projectType === 'mod') {
      await this.installMarketDependencies(version, ctx, installed, warnings, new Set([project.id]), 1);
    }
    return { installed, warnings, destination };
  }

  async listMinecraftVersions(): Promise<MinecraftVersionSummary[]> {
    const now = Date.now();
    if (this.manifestCache && now - this.manifestCache.at < 5 * 60_000) return this.manifestCache.versions;
    let response: Response;
    try {
      response = await fetch(MOJANG_MANIFEST_URL, {
        headers: { 'User-Agent': 'QCL/1.0 (Quick MC Launcher)', Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new LauncherError(`无法获取 Mojang 版本清单：${err instanceof Error ? err.message : String(err)}`, 'MANIFEST_FETCH_FAILED');
    }
    if (!response.ok) {
      throw new LauncherError(`Mojang 版本清单请求失败 HTTP ${response.status}`, 'MANIFEST_FETCH_FAILED');
    }
    const raw = (await response.json()) as { versions?: unknown };
    const rawVersions = Array.isArray(raw.versions) ? raw.versions : [];
    const versions: MinecraftVersionSummary[] = [];
    for (const item of rawVersions) {
      if (!item || typeof item !== 'object') continue;
      const v = item as Record<string, unknown>;
      if (typeof v.id !== 'string' || !v.id) continue;
      const entry: MinecraftVersionSummary = { id: v.id, type: typeof v.type === 'string' ? v.type : 'release' };
      if (typeof v.releaseTime === 'string') entry.releaseTime = v.releaseTime;
      versions.push(entry);
    }
    versions.sort((a, b) => (b.releaseTime ?? '').localeCompare(a.releaseTime ?? ''));
    this.manifestCache = { at: now, versions };
    return versions;
  }

  // ---------- 档案与配置 ----------

  saveVersionProfile(versionId: string, profile: LaunchProfile): void {
    this.config.profiles[versionId] = profile;
    this.persist();
    this.emit('config-changed');
  }

  resetVersionProfile(versionId: string): void {
    delete this.config.profiles[versionId];
    this.persist();
    this.emit('config-changed');
  }

  saveDefaults(profile: LaunchProfile | undefined): void {
    if (profile) this.config.defaults = profile;
    else delete this.config.defaults;
    this.persist();
    this.emit('config-changed');
  }

  setGameDir(gameDir: string): void {
    const resolved = path.resolve(gameDir);
    this.config.gameDir = resolved;
    this.persist();
    this.emit('config-changed');
    this.emit('instances-changed');
  }

  // ---------- 安装与整合包 ----------

  async install(versionId: string, options: { manifestUrl?: string } = {}): Promise<{
    versionId: string;
    downloadedFiles: number;
    skippedFiles: number;
    libraries: number;
    natives: number;
    assets: number;
    chain: string[];
  }> {
    if (this.installInProgress) throw new LauncherError('另一个安装任务正在进行中', 'INSTALL_BUSY');
    this.installInProgress = true;
    try {
      const result = await installVersion({
        gameDir: this.gameDir,
        versionId,
        ...(options.manifestUrl ? { manifestUrl: options.manifestUrl } : {}),
        onProgress: (p: InstallProgress) => this.emit('install-progress', p),
      });
      this.emit('instances-changed');
      return {
        versionId: result.versionId,
        downloadedFiles: result.downloadedFiles,
        skippedFiles: result.skippedFiles,
        libraries: result.libraries,
        natives: result.natives,
        assets: result.assets,
        chain: result.chain,
      };
    } finally {
      this.installInProgress = false;
    }
  }

  analyzePackFile(filePath: string): PackAnalysis {
    const raw: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    return analyzePack(raw, 0);
  }
}

function authUsername(auth: AuthProfile): string {
  return auth.username;
}

/** 从继承链根 id / 版本 id 中提取 Minecraft 版本号（支持 1.21.1-fabric 这类组合 id）。 */
function extractMinecraftVersion(...texts: Array<string | undefined>): string | undefined {
  for (const text of texts) {
    if (!text) continue;
    const match = text.match(/(?<!\d)(\d+\.\d+(?:\.\d+)?)(?!\d)/);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

/** 只保留文件名，防止 Modrinth 返回的文件名包含路径分隔符或非法字符。 */
function sanitizeMarketFilename(name: string): string {
  const base = path
    .basename(String(name || 'download.bin'))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim();
  return (base.length > 0 ? base : `download-${Date.now()}.bin`).slice(0, 180);
}
