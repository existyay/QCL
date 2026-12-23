import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { OsName, SystemProbe } from './model';

function osName(platform: NodeJS.Platform): OsName {
  if (platform === 'win32') return 'windows';
  if (platform === 'darwin') return 'osx';
  return 'linux';
}

function normalizeOsVersion(platform: NodeJS.Platform, release: string): string {
  if (platform === 'darwin') {
    const major = Number.parseInt(release.split('.')[0] ?? '', 10);
    if (Number.isFinite(major) && major >= 20) return `${major - 9}.0`;
    if (Number.isFinite(major) && major >= 5) return `10.${major - 4}`;
    return release || '14.0';
  }
  return release || '10.0';
}

function is64BitArch(arch: string): boolean {
  return ['x64', 'arm64', 'ppc64', 's390x', 'riscv64', 'loong64', 'mips64el'].includes(arch);
}

function roundMb(bytes: number): number {
  return Math.max(0, Math.floor(bytes / (1024 * 1024)));
}

/** 同步探测系统资源；physicalCores 先按 logicalCores 估计，异步版再用平台工具校正。 */
export function probeSystemSync(base?: Partial<SystemProbe>): SystemProbe {
  const platform = process.platform;
  const arch = process.arch;
  const totalRamMb = roundMb(os.totalmem());
  const availableRamMb = Math.min(totalRamMb, roundMb(os.freemem()));
  const logicalCores = Math.max(1, os.cpus().length || 1);
  const cpuModel = os.cpus()[0]?.model ?? 'unknown';
  return {
    platform,
    os: osName(platform),
    osVersion: normalizeOsVersion(platform, os.release()),
    arch,
    is64Bit: is64BitArch(arch),
    cpuModel,
    physicalCores: logicalCores,
    logicalCores,
    totalRamMb,
    availableRamMb,
    ...base,
  };
}

function execShort(command: string, args: string[], timeoutMs = 4000): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve(undefined);
        return;
      }
      resolve(String(stdout));
    });
  });
}

async function detectPhysicalCores(platform: NodeJS.Platform, logical: number): Promise<number | undefined> {
  try {
    if (platform === 'win32') {
      const out = await execShort('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum',
      ]);
      const n = Number.parseInt((out ?? '').trim(), 10);
      return Number.isFinite(n) && n > 0 ? Math.min(n, logical) : undefined;
    }
    if (platform === 'darwin') {
      const out = await execShort('sysctl', ['-n', 'hw.physicalcpu']);
      const n = Number.parseInt((out ?? '').trim(), 10);
      return Number.isFinite(n) && n > 0 ? Math.min(n, logical) : undefined;
    }
    // linux: 统计 /proc/cpuinfo 里唯一的 (physical id, core id)
    const text = fs.readFileSync('/proc/cpuinfo', 'utf8');
    const keys = new Set<string>();
    let physId = '';
    for (const line of text.split('\n')) {
      if (line.startsWith('physical id')) physId = line.split(':')[1]?.trim() ?? '';
      if (line.startsWith('core id')) keys.add(`${physId}:${line.split(':')[1]?.trim() ?? ''}`);
    }
    return keys.size > 0 ? Math.min(keys.size, logical) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 探测系统资源。physicalCores 通过平台工具尽量取真实物理核数（用于 GC/JIT 线程规划）；
 * 探测失败时回退为 logical/2（超线程假设）或 logical。
 */
export async function probeSystem(): Promise<SystemProbe> {
  const base = probeSystemSync();
  const physical = await detectPhysicalCores(base.platform, base.logicalCores);
  const fallback = base.logicalCores > 4 ? Math.max(1, Math.floor(base.logicalCores / 2)) : base.logicalCores;
  return { ...base, physicalCores: physical ?? fallback };
}
