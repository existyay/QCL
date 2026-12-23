import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LauncherError } from './types';

/**
 * 版本 JSON 里可能自带的 JVM 调优参数。调优器接管这些维度时必须先剥离，
 * 否则会出现 "Multiple garbage collectors selected" 或后出现的 -Xmx 覆盖我们激进分配的问题。
 */
const CONFLICT_PATTERNS: RegExp[] = [
  /^-X(?:m[xs]|ss)/, // -Xmx -Xms -Xss
  /^-XX:[+-]Use(G1GC|ZGC|ShenandoahGC|ParallelGC|SerialGC|EpsilonGC|ConcMarkSweepGC)$/i,
  /^-XX:[+-](ZGenerational|AlwaysPreTouch|UseStringDeduplication|UseLargePages|UseTransparentHugePages|ParallelRefProcEnabled|DisableExplicitGC|UseCompressedOops)$/i,
  /^-XX:(MaxGCPauseMillis|G1HeapRegionSize|G1ReservePercent|G1NewSizePercent|G1MaxNewSizePercent|G1HeapWastePercent|G1MixedGCCountTarget|InitiatingHeapOccupancyPercent|SurvivorRatio|MaxTenuringThreshold|ParallelGCThreads|ConcGCThreads|SoftMaxHeapSize|MaxDirectMemorySize|MetaspaceSize|MaxMetaspaceSize|ReservedCodeCacheSize|ThreadStackSize|CICompilerCount|CompileThresholdScaling)=/,
  /^-XX:[+]?AutoCreateSharedArchive$/,
  /^-XX:ArchiveClassesAtExit=/,
  /^-XX:SharedArchiveFile=/,
  /^-Xshare:/,
];

/** 剥离版本 JSON 注入的调优参数（保留 -D 系统属性、-cp、--add-opens 等）。 */
export function filterConflictingJvmArgs(args: string[]): string[] {
  return args.filter((a) => !CONFLICT_PATTERNS.some((re) => re.test(a)));
}

export interface AssembleLaunchInput {
  versionJvmArgs: string[];
  tuningJvmArgs: string[];
  mainClass: string;
  gameArgs: string[];
  classpath: string[];
  /** 默认 true：剥离版本 JSON 里的内存/GC 冲突参数 */
  stripConflicts?: boolean;
}

/**
 * 最终 java 参数：版本 JVM 参数 → 调优 JVM 参数 → 主类 → 游戏参数。
 * 调优参数放在版本参数之后，确保同名 -D / -XX 以调优器为准；调优器不设置版本特有 -D。
 */
export function assembleLaunchArgs(input: AssembleLaunchInput): string[] {
  const strip = input.stripConflicts ?? true;
  const versionArgs = strip ? filterConflictingJvmArgs(input.versionJvmArgs) : [...input.versionJvmArgs];
  const hasClasspathArg = versionArgs.some((a) => a === '-cp' || a === '-classpath' || a === '--class-path');
  const sep = process.platform === 'win32' ? ';' : ':';
  const cpArgs = hasClasspathArg ? [] : ['-cp', input.classpath.join(sep)];
  return [...versionArgs, ...cpArgs, ...input.tuningJvmArgs, input.mainClass, ...input.gameArgs];
}

export function redactArgs(args: string[], secrets: string[]): string[] {
  const nonEmpty = secrets.filter((s) => s && s.length > 0);
  if (nonEmpty.length === 0) return [...args];
  return args.map((arg) => {
    let out = arg;
    for (const secret of nonEmpty) {
      // 短 token（如离线模式 "0"）不做全局替换，避免破坏 "--width 0" 之类无关参数
      if (secret.length < 3) {
        out = out === secret ? '***' : out;
      } else {
        out = out.split(secret).join('***');
      }
    }
    return out;
  });
}

export function formatCommandLine(javaPath: string, args: string[]): string {
  const quote = (a: string): string => (/[\s"']/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  return [quote(javaPath), ...args.map(quote)].join(' ');
}

export interface SpawnJavaOptions {
  javaPath: string;
  args: string[];
  cwd: string;
  env?: NodeJS.ProcessEnv;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  windowsHide?: boolean;
}

export interface JavaExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: string;
}

export interface JavaProcessHandle {
  child: ChildProcess;
  pid: number | undefined;
  command: string;
  args: string[];
  exit: Promise<JavaExit>;
  killedByLauncher: boolean;
  stop(signal?: NodeJS.Signals): boolean;
}

/**
 * JVM 不会为 CDS 归档自动创建父目录：目录不存在时 JDK 25 会在退出阶段直接崩溃
 * （0xC0000409）而不是优雅报错。启动前必须确保这些目录存在。
 */
export function ensureJvmFlagDirectories(jvmArgs: string[]): void {
  for (const arg of jvmArgs) {
    const m = /^-XX:(?:SharedArchiveFile|ArchiveClassesAtExit)=(.+)$/.exec(arg);
    if (!m || !m[1]) continue;
    try {
      fs.mkdirSync(path.dirname(path.resolve(m[1])), { recursive: true });
    } catch (err) {
      throw new LauncherError(`无法创建 JVM 归档目录（${arg}）`, 'JVM_FLAG_DIR_FAILED', err);
    }
  }
}

/** 启动 java 子进程；stdout/stderr 以 UTF-8 文本流式回调。不抛同步异常，启动失败体现在 exit.error。 */
export function spawnJava(options: SpawnJavaOptions): JavaProcessHandle {
  // 先修好 CDS 目录，避免 JVM 退出阶段崩溃（见 ensureJvmFlagDirectories 注释）
  ensureJvmFlagDirectories(options.args);
  let child: ChildProcess;
  try {
    child = spawn(options.javaPath, options.args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: options.windowsHide ?? true,
    });
  } catch (err) {
    throw new LauncherError(`无法启动 Java: ${err instanceof Error ? err.message : String(err)}`, 'JAVA_SPAWN_FAILED', err);
  }
  let settleExit!: (result: JavaExit) => void;
  const exit = new Promise<JavaExit>((resolve) => {
    settleExit = resolve;
  });
  let settled = false;
  const finish = (result: JavaExit): void => {
    if (settled) return;
    settled = true;
    settleExit(result);
  };

  const handle: JavaProcessHandle = {
    child,
    pid: child.pid,
    command: formatCommandLine(options.javaPath, options.args),
    args: options.args,
    killedByLauncher: false,
    exit,
    stop(signal: NodeJS.Signals = 'SIGTERM'): boolean {
      handle.killedByLauncher = true;
      if (child.exitCode !== null || child.signalCode !== null) return false;
      return child.kill(signal);
    },
  };

  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => options.onStdout?.(chunk));
  child.stderr?.on('data', (chunk: string) => options.onStderr?.(chunk));

  child.once('error', (err) => {
    options.onStderr?.(`[QCL] 启动 Java 失败: ${err.message}\n`);
    finish({ code: null, signal: null, error: err.message });
  });
  let pendingExit: JavaExit | null = null;
  child.once('exit', (code, signal) => {
    pendingExit = { code, signal };
    // 少见的“exit 后 stdio 迟迟不关闭”场景：1 秒后兜底返回，避免调用方无限等待
    const timer = setTimeout(() => {
      if (pendingExit) finish(pendingExit);
    }, 1000);
    timer.unref?.();
  });
  // close 在 stdio 完全关闭之后触发，用它结算以保证日志/最后输出不丢
  child.once('close', (code, signal) => {
    finish({ code: code ?? pendingExit?.code ?? null, signal: signal ?? pendingExit?.signal ?? null });
  });

  return handle;
}
