#!/usr/bin/env node
import path from 'node:path';
import process from 'node:process';
import { LauncherError, offlineUuid, type InstallProgress } from '@qcl/core';
import {
  DEFAULT_PROFILE,
  QUICK_PRESETS,
  gcDisplayName,
  probeSystem,
  resolveProfile,
  type LaunchProfile,
} from '@qcl/tuning';
import { scanModsDir } from '@qcl/pack';
import { QclService } from '@qcl/service';

interface ParsedArgs {
  command?: string;
  positionals: string[];
  flags: Record<string, string | true>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | true> = {};
  const booleanFlags = new Set(['json', 'reset', 'help', 'version']);
  let i = 0;
  while (i < argv.length) {
    const token = argv[i] ?? '';
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 0) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (!booleanFlags.has(key) && next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (token === '-h') {
      flags.help = true;
    } else {
      positionals.push(token);
    }
    i++;
  }
  return { command: positionals.shift(), positionals, flags };
}

function strFlag(parsed: ParsedArgs, name: string): string | undefined {
  const v = parsed.flags[name];
  return typeof v === 'string' ? v : undefined;
}

function bar(done: number, total: number, width = 28): string {
  const ratio = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const filled = Math.round(ratio * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}] ${Math.round(ratio * 100)}%`;
}

function printHelp(): void {
  console.log(`QCL CLI — 高性能 MC 启动器内核

用法: qcl <command> [options]

命令:
  probe                              探测系统资源与全部 Java 运行时
  list                               列出实例（加载器、mod 数、整合包等级）
  plan <versionId> [--user 名]       预演启动：内存/GC/JIT/CDS 计划与完整命令行
  launch <versionId> [--user 名]     启动游戏并实时输出日志
  install <versionId> [--manifest URL]  从官方 manifest 安装原版版本（含资源）
  profile <versionId> [--set JSON] [--reset]   查看/保存/重置版本调优档案
  presets                            显示快捷调优预设
  pack <manifest.json>               分析 CurseForge / Modrinth 整合包并推荐调优
  mods [modsDir]                     扫描 mods 目录
  stop                               停止由本进程启动的游戏
  config                             显示配置与目录

通用选项:
  --game-dir <目录>                  覆盖 .minecraft 目录
  --data-dir <目录>                  覆盖启动器数据目录
  --json                             机器可读输出（plan / config）
  -h, --help                         帮助`);
}

function makeService(parsed: ParsedArgs): QclService {
  const options: { dataDir?: string; gameDir?: string } = {};
  const dataDir = strFlag(parsed, 'data-dir');
  const gameDir = strFlag(parsed, 'game-dir');
  if (dataDir) options.dataDir = dataDir;
  if (gameDir) options.gameDir = gameDir;
  return new QclService(options);
}

function printError(err: unknown): void {
  if (err instanceof LauncherError) {
    console.error(`错误 [${err.code}]: ${err.message}`);
  } else {
    console.error(`错误: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function cmdProbe(parsed: ParsedArgs): Promise<number> {
  const service = makeService(parsed);
  const probe = await probeSystem();
  const runtimes = await service.getRuntimes();
  if (parsed.flags.json) {
    console.log(JSON.stringify({ probe, java: runtimes, paths: { dataDir: service.dataDir, gameDir: service.gameDir } }, null, 2));
    return 0;
  }
  console.log('=== 系统 ===');
  console.log(`平台      : ${probe.platform} ${probe.arch}（${probe.is64Bit ? '64 位' : '32 位'}）  ${probe.osVersion}`);
  console.log(`CPU       : ${probe.cpuModel}（物理核心 ${probe.physicalCores} / 逻辑核心 ${probe.logicalCores}）`);
  console.log(`内存      : 可用 ${probe.availableRamMb} MB / 总计 ${probe.totalRamMb} MB`);
  console.log('=== Java 运行时 ===');
  if (runtimes.length === 0) {
    console.log('未发现 Java 运行时。安装 JDK 17/21 并加入 JAVA_HOME 或 PATH。');
  }
  for (const rt of runtimes) {
    const caps = rt.capabilities;
    const gcs = ['G1'];
    if (caps.zgc) gcs.push(caps.generationalZgc ? 'ZGC(分代)' : 'ZGC');
    if (caps.shenandoah) gcs.push('Shenandoah');
    console.log(`- Java ${rt.major} ${rt.is64Bit ? '64bit' : '32bit'}  ${rt.vendor}  ${rt.fullVersion}`);
    console.log(`  路径: ${rt.path}`);
    console.log(`  能力: ${gcs.join(', ')}${caps.autoCreateSharedArchive ? ', AutoCDS' : caps.cdsDynamic ? ', AppCDS' : ''}`);
  }
  console.log('=== 路径 ===');
  console.log(`游戏目录  : ${service.gameDir}`);
  console.log(`数据目录  : ${service.dataDir}`);
  return 0;
}

async function cmdList(parsed: ParsedArgs): Promise<number> {
  const service = makeService(parsed);
  const instances = await service.listInstances();
  if (parsed.flags.json) {
    console.log(JSON.stringify(instances, null, 2));
    return 0;
  }
  if (instances.length === 0) {
    console.log(`没有发现任何实例（${path.join(service.gameDir, 'versions')}）。`);
    console.log('可以先用: qcl install <版本号>（例如 1.21.1）；Fabric/Forge 版本可手动放入 versions/<id>/<id>.json。');
    return 0;
  }
  console.log(`${'版本'.padEnd(28)} ${'加载器'.padEnd(10)} ${'Java'.padEnd(5)} ${'mod'.padEnd(6)} ${'包等级'.padEnd(8)} 档案`);
  for (const inst of instances) {
    if (inst.error) {
      console.log(`${inst.id.padEnd(28)} 无法解析: ${inst.error}`);
      continue;
    }
    const loader = inst.loaderVersion ? `${inst.loader}@${inst.loaderVersion}` : inst.loader;
    console.log(
      `${inst.id.padEnd(28)} ${loader.slice(0, 10).padEnd(10)} ${String(inst.javaMajor).padEnd(5)} ${String(inst.modCount).padEnd(6)} ${inst.packClass.padEnd(8)} ${inst.hasProfile ? (inst.profile?.label ?? '已配置') : '默认'}`,
    );
  }
  return 0;
}

async function cmdPlan(parsed: ParsedArgs): Promise<number> {
  const versionId = parsed.positionals[0];
  if (!versionId) {
    console.error('用法: qcl plan <versionId> [--user 名]');
    return 1;
  }
  const service = makeService(parsed);
  const preview = await service.previewLaunch(versionId, strFlag(parsed, 'user'));
  if (parsed.flags.json) {
    console.log(JSON.stringify(preview, null, 2));
    return 0;
  }
  const { plan } = preview;
  const mem = plan.memory;
  console.log(`=== 调优计划：${versionId} ===`);
  console.log(`Java      : ${preview.java.major} (${preview.java.vendor}) ${preview.java.path}`);
  console.log(`加载器    : ${preview.loader}，mod ${preview.modCount} 个 → 整合包等级 ${plan.packClass}`);
  console.log(
    `内存      : 堆 ${mem.heapMb} MB（Xms ${mem.minHeapMb} MB / 期望 ${mem.desiredHeapMb} MB / 可用内存安全上限 ${mem.capMb} MB）`,
  );
  console.log(`           直接内存 ${mem.directMemoryMb} MB，元空间 ${mem.metaspaceMb} MB，代码缓存 ${mem.codeCacheMb} MB，线程栈 ${mem.threadStackKb} KB`);
  console.log(`           分配前可用 ${mem.availableRamMb} MB / 总 ${mem.totalRamMb} MB，分配后预计剩余 ${mem.availableAfterHeapMb} MB`);
  console.log(`GC        : ${gcDisplayName(plan.gcKind)}（${plan.gc.auto ? '自动' : '手动'}）`);
  console.log(`CDS 归档  : ${preview.cdsArchiveFile}（${preview.cdsArchiveExists ? '已存在' : '首次运行时自动生成'}）`);
  if (preview.warnings.length > 0) {
    console.log('--- 警告 ---');
    for (const w of preview.warnings) console.log(`  ! ${w}`);
  }
  console.log('--- 调优理由 ---');
  for (const r of plan.rationale) {
    console.log(`  [${r.category}]${r.flag ? ` ${r.flag}` : ''} — ${r.reason}`);
  }
  console.log('--- JVM 参数 ---');
  console.log(preview.args.filter((a) => a.startsWith('-')).join(' '));
  console.log('--- 完整命令（访问令牌已脱敏）---');
  console.log(preview.commandLine);
  return 0;
}

async function cmdLaunch(parsed: ParsedArgs): Promise<number> {
  const versionId = parsed.positionals[0];
  if (!versionId) {
    console.error('用法: qcl launch <versionId> [--user 名]');
    return 1;
  }
  const service = makeService(parsed);
  service.on('log', (e: { stream: string; text: string }) => {
    if (e.stream === 'stderr') process.stderr.write(e.text);
    else process.stdout.write(e.text);
  });
  const exitPromise = new Promise<number>((resolve) => {
    service.on('exit', (e: { code: number | null; signal: string | null; error?: string }) => {
      if (e.error) console.error(`[QCL] 启动失败: ${e.error}`);
      resolve(e.code ?? (e.signal ? 1 : 0));
    });
  });
  process.on('SIGINT', () => {
    console.log('\n[QCL] 正在停止游戏进程…');
    service.stop();
  });
  const info = await service.launch(versionId, strFlag(parsed, 'user'));
  if (!parsed.flags.json) {
    console.log(`[QCL] PID ${info.pid ?? '?'}，堆 ${info.heapMb} MB，GC ${info.gcKind}，日志 ${info.logFile}`);
  }
  return exitPromise;
}

async function cmdInstall(parsed: ParsedArgs): Promise<number> {
  const versionId = parsed.positionals[0];
  if (!versionId) {
    console.error('用法: qcl install <versionId> [--manifest URL]');
    return 1;
  }
  const service = makeService(parsed);
  let lastStage = '';
  let lastPct = -1;
  service.on('install-progress', (p: InstallProgress) => {
    const pct = p.total > 0 ? Math.round((p.completed / p.total) * 100) : 0;
    if (p.stage !== lastStage || pct !== lastPct) {
      lastStage = p.stage;
      lastPct = pct;
      const bytes = p.bytesTotal ? `  ${bar(p.bytesDone ?? 0, p.bytesTotal)}` : '';
      process.stdout.write(`\r[${p.stage}] ${p.completed}/${p.total} ${bar(p.completed, p.total)}${bytes}   `);
    }
  });
  const manifestUrl = strFlag(parsed, 'manifest');
  const result = await service.install(versionId, manifestUrl ? { manifestUrl } : {});
  process.stdout.write('\n');
  console.log(
    `安装完成：${result.versionId}（继承链 ${result.chain.join(' → ')}）\n新下载 ${result.downloadedFiles} 个文件，跳过 ${result.skippedFiles} 个；库 ${result.libraries}，natives ${result.natives}，资源 ${result.assets}`,
  );
  return 0;
}

async function cmdProfile(parsed: ParsedArgs): Promise<number> {
  const versionId = parsed.positionals[0];
  if (!versionId) {
    console.error('用法: qcl profile <versionId> [--set JSON] [--reset]');
    return 1;
  }
  const service = makeService(parsed);
  const snapshot = service.getConfigSnapshot();
  if (parsed.flags.reset) {
    service.resetVersionProfile(versionId);
    console.log(`已重置 ${versionId} 的调优档案`);
    return 0;
  }
  const setJson = strFlag(parsed, 'set');
  if (setJson) {
    let parsedProfile: unknown;
    try {
      parsedProfile = JSON.parse(setJson);
    } catch {
      console.error('--set 需要合法 JSON 对象，例如: \'{"allocation":"aggressive","gc":"zgc","memory":{"mode":"manual","maxMb":12288}}\'');
      return 1;
    }
    if (!parsedProfile || typeof parsedProfile !== 'object' || Array.isArray(parsedProfile)) {
      console.error('--set 必须是 JSON 对象');
      return 1;
    }
    const merged = { ...(snapshot.config.profiles[versionId] ?? {}), ...(parsedProfile as LaunchProfile) };
    service.saveVersionProfile(versionId, merged);
    console.log(`已保存 ${versionId} 的调优档案：`);
    console.log(JSON.stringify(resolveProfile(snapshot.config.defaults, merged), null, 2));
    return 0;
  }
  const stored = snapshot.config.profiles[versionId];
  if (!stored) {
    console.log(`${versionId} 没有专属档案，当前使用默认调优：`);
    console.log(JSON.stringify(resolveProfile(snapshot.config.defaults), null, 2));
    return 0;
  }
  console.log(JSON.stringify(stored, null, 2));
  return 0;
}

function cmdPresets(): number {
  console.log('快捷预设（保存档案时直接使用对应 allocation 等字段，或由桌面端一键套用）:');
  for (const [name, preset] of Object.entries(QUICK_PRESETS)) {
    console.log(`- ${name}: ${JSON.stringify(preset)}`);
  }
  console.log('\n默认值:', JSON.stringify(DEFAULT_PROFILE, null, 2));
  console.log('\n手动分配示例: qcl profile 1.21.1 --set \'{"allocation":"aggressive","memory":{"mode":"manual","maxMb":12288},"gc":"zgc"}\'');
  return 0;
}

function cmdMods(parsed: ParsedArgs): number {
  const dir = parsed.positionals[0] ?? path.join(makeService(parsed).gameDir, 'mods');
  const scan = scanModsDir(dir);
  console.log(`目录: ${dir}`);
  console.log(`jar ${scan.jarCount} 个，已禁用 ${scan.disabledCount} 个，总计 ${(scan.totalBytes / 1024 / 1024).toFixed(1)} MB`);
  for (const item of scan.largest) console.log(`  ${(item.bytes / 1024 / 1024).toFixed(1).padStart(8)} MB  ${item.name}`);
  return 0;
}

function cmdPack(parsed: ParsedArgs): number {
  const file = parsed.positionals[0];
  if (!file) {
    console.error('用法: qcl pack <manifest.json | modrinth.index.json>');
    return 1;
  }
  const service = makeService(parsed);
  const analysis = service.analyzePackFile(file);
  if (parsed.flags.json) {
    console.log(JSON.stringify(analysis, null, 2));
    return 0;
  }
  console.log(`整合包    : ${analysis.name}（${analysis.format}）`);
  console.log(`MC / 加载器: ${analysis.minecraftVersion} / ${analysis.loader}${analysis.loaderVersion ? ` ${analysis.loaderVersion}` : ''}`);
  console.log(`文件数    : ${analysis.fileCount}（必需 ${analysis.requiredFileCount}）→ 整合包等级 ${analysis.packClass}`);
  console.log('推荐档案  :');
  console.log(JSON.stringify(analysis.recommended, null, 2));
  return 0;
}

function cmdConfig(parsed: ParsedArgs): number {
  const service = makeService(parsed);
  const snap = service.getConfigSnapshot();
  if (parsed.flags.json) {
    console.log(JSON.stringify(snap, null, 2));
    return 0;
  }
  console.log(`数据目录: ${snap.dataDir}`);
  console.log(`游戏目录: ${snap.gameDir}`);
  console.log(`默认档案: ${JSON.stringify(snap.config.defaults ?? {})}`);
  console.log(`专属档案: ${Object.keys(snap.config.profiles).length} 个${Object.keys(snap.config.profiles).length ? `（${Object.keys(snap.config.profiles).join(', ')}）` : ''}`);
  console.log(`上次用户名: ${snap.config.lastUsername ?? '（无）'}（离线 UUID: ${offlineUuid(snap.config.lastUsername ?? 'Player')}）`);
  return 0;
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.command || parsed.flags.help || parsed.command === 'help') {
    printHelp();
    return 0;
  }
  try {
    switch (parsed.command) {
      case 'probe':
      case 'system':
        return await cmdProbe(parsed);
      case 'list':
        return await cmdList(parsed);
      case 'plan':
        return await cmdPlan(parsed);
      case 'launch':
        return await cmdLaunch(parsed);
      case 'install':
        return await cmdInstall(parsed);
      case 'profile':
        return await cmdProfile(parsed);
      case 'presets':
        return cmdPresets();
      case 'mods':
        return cmdMods(parsed);
      case 'pack':
        return cmdPack(parsed);
      case 'config':
        return cmdConfig(parsed);
      default:
        console.error(`未知命令: ${parsed.command}\n`);
        printHelp();
        return 1;
    }
  } catch (err) {
    printError(err);
    return 1;
  }
}

main().then((code) => {
  process.exitCode = code;
});
