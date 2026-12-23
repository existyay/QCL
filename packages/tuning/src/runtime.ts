import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JavaInfo } from './model';
import { detectJava, javaExecutableName } from './java';

function uniqueExisting(candidates: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    try {
      if (!fs.existsSync(c) || !fs.statSync(c).isFile()) continue;
      const real = fs.realpathSync(c);
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
    } catch {
      // 忽略不可访问的路径
    }
  }
  return out;
}

function listDirs(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name));
  } catch {
    return [];
  }
}

/** 收集常见的 Java 安装位置（不执行探测）。 */
export function candidateJavaPaths(platform: NodeJS.Platform = process.platform, dataDir?: string): string[] {
  const exe = javaExecutableName();
  const candidates: string[] = [];

  if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin', exe));
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, exe));
  }
  if (dataDir) {
    for (const rt of listDirs(path.join(dataDir, 'runtimes'))) {
      candidates.push(path.join(rt, 'bin', exe));
      candidates.push(path.join(rt, 'Contents', 'Home', 'bin', exe));
      for (const nested of listDirs(rt)) candidates.push(path.join(nested, 'bin', exe));
    }
  }

  if (platform === 'win32') {
    const roots = [
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : undefined,
    ].filter((r): r is string => !!r);
    const vendors = ['Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'Zulu', 'Microsoft', 'BellSoft', 'Amazon Corretto', 'Semeru', 'GraalVM', 'OpenJDK'];
    for (const root of roots) {
      for (const vendor of vendors) {
        const base = path.join(root, vendor);
        if (vendor === 'Microsoft') {
          for (const d of listDirs(path.join(root, 'Microsoft'))) candidates.push(path.join(d, 'bin', exe));
          continue;
        }
        for (const d of listDirs(base)) {
          candidates.push(path.join(d, 'bin', exe));
          // Adoptium 等可能再嵌套一层 jdk-xx
          for (const n of listDirs(d)) candidates.push(path.join(n, 'bin', exe));
        }
      }
    }
    // Oracle javapath 指向真实 JDK；把 symlink 目录也作为候选
    const javaHome = path.join(rootWindowsSystem(), 'Common Files', 'Oracle', 'Java');
    for (const d of listDirs(javaHome)) candidates.push(path.join(d, exe));
  } else if (platform === 'darwin') {
    for (const home of listDirs('/Library/Java/JavaVirtualMachines')) {
      candidates.push(path.join(home, 'Contents', 'Home', 'bin', exe));
    }
    candidates.push('/usr/bin/java');
    const jvmHome = path.join(os.homedir(), 'Library', 'Java', 'JavaVirtualMachines');
    for (const home of listDirs(jvmHome)) candidates.push(path.join(home, 'Contents', 'Home', 'bin', exe));
  } else {
    for (const home of listDirs('/usr/lib/jvm')) candidates.push(path.join(home, 'bin', exe));
    for (const home of listDirs(path.join(os.homedir(), '.sdkman', 'candidates', 'java'))) {
      candidates.push(path.join(home, 'bin', exe));
    }
    for (const home of listDirs('/opt/java')) candidates.push(path.join(home, 'bin', exe));
  }
  return uniqueExisting(candidates);
}

function rootWindowsSystem(): string {
  return process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
}

export interface DiscoverRuntimesOptions {
  dataDir?: string;
  /** 额外指定的 java 可执行文件（profile.javaPath） */
  extraPaths?: string[];
  probeShenandoah?: boolean;
  concurrency?: number;
}

export interface DiscoveredRuntimes {
  runtimes: JavaInfo[];
  failed: Array<{ path: string; error: string }>;
}

/** 探测所有候选 Java，按主版本升序返回。 */
export async function discoverRuntimes(options: DiscoverRuntimesOptions = {}): Promise<DiscoveredRuntimes> {
  const candidates = uniqueExisting([...(options.extraPaths ?? []), ...candidateJavaPaths(process.platform, options.dataDir)]);
  const concurrency = Math.max(1, options.concurrency ?? 6);
  const runtimes: JavaInfo[] = [];
  const failed: Array<{ path: string; error: string }> = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      const exe = candidates[i];
      if (!exe) return;
      try {
        runtimes.push(await detectJava(exe, { probeShenandoah: options.probeShenandoah ?? true }));
      } catch (err) {
        failed.push({ path: exe, error: err instanceof Error ? err.message : String(err) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, () => worker()));
  runtimes.sort((a, b) => a.major - b.major || a.fullVersion.localeCompare(b.fullVersion));
  // 同一个 JDK 常通过 javapath / PATH 软链接或副本暴露多次：按版本指纹去重，优先保留真实安装路径
  const deduped: JavaInfo[] = [];
  const indexByFingerprint = new Map<string, number>();
  for (const runtime of runtimes) {
    const normalizedArch = ['amd64', 'x86_64', 'x64'].includes(runtime.arch.toLowerCase())
      ? 'x64'
      : ['aarch64', 'arm64'].includes(runtime.arch.toLowerCase())
        ? 'arm64'
        : runtime.arch.toLowerCase();
    const fingerprint = `${runtime.major}|${runtime.fullVersion}|${runtime.is64Bit}|${normalizedArch}`;
    const existingIndex = indexByFingerprint.get(fingerprint);
    if (existingIndex === undefined) {
      indexByFingerprint.set(fingerprint, deduped.length);
      deduped.push(runtime);
      continue;
    }
    const existing = deduped[existingIndex];
    if (existing && existing.path.toLowerCase().includes('javapath') && !runtime.path.toLowerCase().includes('javapath')) {
      deduped[existingIndex] = runtime;
    }
  }
  return { runtimes: deduped, failed };
}

function samePath(a: string, b: string): boolean {
  const na = path.resolve(a);
  const nb = path.resolve(b);
  if (process.platform === 'win32') return na.toLowerCase() === nb.toLowerCase();
  return na === nb;
}

export interface RuntimeChoice {
  runtime?: JavaInfo;
  error?: string;
  warning?: string;
  reason: string;
}

/**
 * 为版本选择 Java 运行时：
 * - profile.javaPath 优先（版本不匹配只警告）
 * - 否则精确匹配所需主版本（同主版本取最高补丁）
 * - 否则取不低于所需版本的最小主版本（警告）
 * - 都没有则返回 error 与可操作提示
 */
export function chooseRuntime(
  runtimes: JavaInfo[],
  requiredMajor: number,
  options: { javaPathOverride?: string } = {},
): RuntimeChoice {
  if (options.javaPathOverride) {
    const override = runtimes.find((r) => samePath(r.path, options.javaPathOverride!));
    if (override) {
      if (override.major < requiredMajor) {
        return {
          runtime: override,
          reason: `使用档案指定的 Java ${override.major}（${override.path}）`,
          warning: `该版本需要 Java ${requiredMajor}+，指定的 Java ${override.major} 可能无法启动。`,
        };
      }
      if (override.major > requiredMajor && requiredMajor <= 8) {
        return {
          runtime: override,
          reason: `使用档案指定的 Java ${override.major}（${override.path}）`,
          warning: `旧版 Minecraft 通常需要 Java 8；Java ${override.major} 可能因反射/启动器兼容问题失败。`,
        };
      }
      if (override.major > requiredMajor) {
        return {
          runtime: override,
          reason: `使用档案指定的 Java ${override.major}（${override.path}）`,
          warning: `该版本声明需要 Java ${requiredMajor}，指定了更高的 Java ${override.major}（通常可用，但模组不一定兼容）。`,
        };
      }
      return { runtime: override, reason: `使用档案指定的 Java ${override.major}（${override.path}）` };
    }
    // override 不在已探测列表：没有预探测信息，无法安全使用
    return {
      runtime: undefined,
      error: `档案指定的 Java 不可用：${options.javaPathOverride}。请确认路径存在且可执行，或清空该版本的 Java 路径覆盖。`,
      reason: '档案指定的 Java 不可用',
    };
  }

  const sorted = [...runtimes].sort((a, b) => a.major - b.major || b.fullVersion.localeCompare(a.fullVersion));
  const exact = sorted.filter((r) => r.major === requiredMajor);
  const preferredExact = exact.find((r) => r.is64Bit) ?? exact[0];
  if (preferredExact) {
    return { runtime: preferredExact, reason: `精确匹配 Java ${requiredMajor}（${preferredExact.path}）` };
  }
  const newer = sorted.filter((r) => r.major >= requiredMajor);
  const chosen = newer[0];
  if (chosen) {
    if (requiredMajor <= 8) {
      return {
        runtime: chosen,
        reason: `未找到 Java ${requiredMajor}，改用 Java ${chosen.major}（${chosen.path}）`,
        warning: `旧版 Minecraft 需要 Java 8，但只找到 Java ${chosen.major}；启动失败风险较高，建议安装 Java 8 并在版本档案中指定。`,
      };
    }
    return {
      runtime: chosen,
      reason: `未找到 Java ${requiredMajor}，使用更高的 Java ${chosen.major}（${chosen.path}）`,
      warning: `该版本声明需要 Java ${requiredMajor}，已回退到 Java ${chosen.major}；个别模组/加载器可能不兼容。建议安装 Java ${requiredMajor}。`,
    };
  }
  const found = sorted.length === 0 ? '未发现任何 Java 运行时' : `仅发现 Java ${[...new Set(sorted.map((r) => r.major))].join('/')}`;
  return {
    runtime: undefined,
    error: `该版本需要 Java ${requiredMajor} 或更高版本，但${found}。请安装对应 JDK/JRE 后重试（QCL 会自动扫描 JAVA_HOME、PATH 及常见安装目录）。`,
    reason: `缺少 Java ${requiredMajor}+`,
  };
}
