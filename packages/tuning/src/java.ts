import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { JavaCapabilities, JavaInfo } from './model';

function execCapture(exe: string, args: string[], timeoutMs = 6000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(exe, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      let code = 0;
      if (err) {
        const errno = (err as NodeJS.ErrnoException).code;
        code = typeof errno === 'number' ? errno : 1;
      }
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

export interface ParsedJavaVersion {
  major: number;
  fullVersion: string;
  is64Bit: boolean;
  vendorHint?: string;
}

/**
 * 解析 `java -version` 输出：
 *  - java version "1.8.0_401"          -> 8
 *  - openjdk version "17.0.21" ...      -> 17
 *  - java version "25.0.5.1" ...        -> 25
 */
export function parseJavaVersionOutput(output: string): ParsedJavaVersion | undefined {
  const m = output.match(/version\s+"([^"]+)"/);
  if (!m || !m[1]) return undefined;
  const fullVersion = m[1];
  let major: number;
  if (fullVersion.startsWith('1.')) {
    major = Number.parseInt(fullVersion.split('.')[1] ?? '', 10);
  } else {
    major = Number.parseInt(fullVersion.split(/[._+-]/)[0] ?? '', 10);
  }
  if (!Number.isFinite(major) || major <= 0) return undefined;
  const is64Bit = /\b64-Bit\b/.test(output) || /\b(amd64|x86_64|aarch64)\b/i.test(output);
  let vendorHint: string | undefined;
  if (/OpenJDK|Zulu|Temurin|Adoptium|Microsoft|Corretto|IBM|Semeru|GraalVM/.test(output)) {
    const vm = output.match(/Zulu|Temurin|Adoptium|Microsoft|Corretto|IBM|Semeru|GraalVM|OpenJDK/);
    if (vm) vendorHint = vm[0];
  } else if (/Oracle|HotSpot/.test(output)) {
    vendorHint = 'Oracle';
  }
  return { major, fullVersion, is64Bit, ...(vendorHint ? { vendorHint } : {}) };
}

function readReleaseFile(javaExe: string): Record<string, string> {
  // javaExe = <home>/bin/java(.exe)，release 文件在 <home>/release
  const candidates = [
    path.join(path.dirname(path.dirname(javaExe)), 'release'),
    path.join(path.dirname(javaExe), 'release'),
  ];
  for (const file of candidates) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      const out: Record<string, string> = {};
      for (const line of text.split('\n')) {
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        let value = line.slice(eq + 1).trim();
        if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
        out[key] = value;
      }
      return out;
    } catch {
      // 继续尝试下一个候选
    }
  }
  return {};
}

export function javaExecutableName(): string {
  return process.platform === 'win32' ? 'java.exe' : 'java';
}

/** 根据主版本与运行时能力构造能力矩阵（Shenandoah 是否真实存在由 probeJavaShenandoah 决定）。 */
export function deriveCapabilities(major: number, is64Bit: boolean, shenandoah: boolean): JavaCapabilities {
  return {
    zgc: is64Bit && major >= 17,
    generationalZgc: is64Bit && major >= 21,
    shenandoah: is64Bit && major >= 15 && shenandoah,
    cdsDynamic: major >= 13,
    autoCreateSharedArchive: major >= 19,
    compressedOops: is64Bit,
    stringDedup: major >= 8,
  };
}

/** 真正跑一次 JVM 探测 Shenandoah 是否可用（Oracle JDK 会报 Option not supported）。 */
export async function probeJavaShenandoah(exe: string, major: number): Promise<boolean> {
  if (major < 15) return false;
  const unlock = major < 15 ? ['-XX:+UnlockExperimentalVMOptions'] : [];
  const r = await execCapture(exe, [...unlock, '-XX:+UseShenandoahGC', '-version'], 6000);
  return r.code === 0 && /version\s+"/.test(`${r.stdout}${r.stderr}`);
}

const cache = new Map<string, Promise<JavaInfo>>();

export interface DetectJavaOptions {
  /** 默认 true：运行一次 JVM 探测 Shenandoah（Oracle JDK 不含） */
  probeShenandoah?: boolean;
}

/**
 * 探测一个 java 可执行文件：版本、位数、供应商、真实能力。
 * 路径不存在 / 无法解析版本时抛错。结果按路径缓存。
 */
export async function detectJava(exePath: string, options: DetectJavaOptions = {}): Promise<JavaInfo> {
  const resolved = path.resolve(exePath);
  const cacheKey = `${resolved}|${options.probeShenandoah === false ? 'fast' : 'full'}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const job = (async (): Promise<JavaInfo> => {
    if (!fs.existsSync(resolved)) {
      throw new Error(`Java 可执行文件不存在: ${resolved}`);
    }
    const run = await execCapture(resolved, ['-version']);
    const combined = `${run.stdout}\n${run.stderr}`;
    const parsed = parseJavaVersionOutput(combined);
    if (!parsed) {
      throw new Error(`无法解析 Java 版本输出: ${resolved}`);
    }
    const release = readReleaseFile(resolved);
    const releaseVersion = release.JAVA_VERSION;
    const fullVersion = releaseVersion ?? parsed.fullVersion;
    const vendor = release.IMPLEMENTOR || parsed.vendorHint || 'unknown';
    const releaseArch = release.OS_ARCH;
    const is64Bit = releaseArch ? ['x86_64', 'amd64', 'aarch64', 'ppc64le', 's390x', 'riscv64'].includes(releaseArch.toLowerCase()) : parsed.is64Bit;
    const arch = releaseArch || (is64Bit ? 'x64' : 'x86');
    const shenandoah = options.probeShenandoah === false ? false : await probeJavaShenandoah(resolved, parsed.major);
    return {
      path: resolved,
      major: parsed.major,
      fullVersion,
      vendor,
      is64Bit,
      arch,
      capabilities: deriveCapabilities(parsed.major, is64Bit, shenandoah),
    };
  })();
  cache.set(cacheKey, job);
  // 失败的探测不缓存
  job.catch(() => cache.delete(cacheKey));
  return job;
}

export function clearJavaDetectionCache(): void {
  cache.clear();
}

/** 版本 JSON 的 javaVersion.majorVersion；缺失时按 Mojang 历史默认为 8。 */
export function requiredJavaMajor(versionJava?: { majorVersion?: number } | null): number {
  const v = versionJava?.majorVersion;
  return typeof v === 'number' && v > 0 ? v : 8;
}
