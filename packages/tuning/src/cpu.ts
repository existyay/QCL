import { execFile } from 'node:child_process';
import type { CpuProfile, SystemProbe } from './model';

export interface AffinitySelection {
  /** 空数组表示不限制 */
  coreIds: number[];
  /** Windows ProcessorAffinity 需要的 16 进制位掩码（不含 0x 前缀时是字符串 "3f" 形式，此处带 0x） */
  maskHex?: string;
  warnings: string[];
}

/**
 * 解析 CPU 亲和性表达式：
 *  - "0-3,6"  核心列表（允许跨度）
 *  - "0x3F"   16 进制位掩码（必须在 logicalCores 范围内）
 *  - 空字符串 不限制
 */
export function parseAffinity(spec: string | undefined, logicalCores: number): AffinitySelection {
  const warnings: string[] = [];
  const trimmed = (spec ?? '').trim();
  if (!trimmed) return { coreIds: [], warnings };
  const lastCore = Math.max(0, logicalCores - 1);

  if (/^0x[0-9a-f]+$/i.test(trimmed)) {
    const mask = BigInt(trimmed);
    const allowed = (1n << BigInt(logicalCores)) - 1n;
    if (mask === 0n || mask > allowed) {
      warnings.push(`CPU 亲和性位掩码 ${trimmed} 超出当前逻辑核心数 ${logicalCores}，已忽略。`);
      return { coreIds: [], warnings };
    }
    const ids: number[] = [];
    for (let i = 0; i < logicalCores; i++) {
      if ((mask & (1n << BigInt(i))) !== 0n) ids.push(i);
    }
    return { coreIds: ids, maskHex: `0x${mask.toString(16)}`, warnings };
  }

  const set = new Set<number>();
  let bad = false;
  for (const part of trimmed.split(',')) {
    const seg = part.trim();
    if (!seg) continue;
    const range = seg.match(/^(\d+)\s*-\s*(\d+)$/);
    if (range) {
      const a = Number.parseInt(range[1] ?? '', 10);
      const b = Number.parseInt(range[2] ?? '', 10);
      if (!Number.isFinite(a) || !Number.isFinite(b) || a > b || b > lastCore) {
        bad = true;
        break;
      }
      for (let i = a; i <= b; i++) set.add(i);
      continue;
    }
    if (/^\d+$/.test(seg)) {
      const n = Number.parseInt(seg, 10);
      if (n > lastCore) {
        bad = true;
        break;
      }
      set.add(n);
      continue;
    }
    bad = true;
    break;
  }
  if (bad || set.size === 0) {
    warnings.push(`无法解析 CPU 亲和性表达式 "${trimmed}"（逻辑核心编号范围 0-${lastCore}，示例 "0-3,6" 或 "0x3F"），已忽略。`);
    return { coreIds: [], warnings };
  }
  const ids = [...set].sort((a, b) => a - b);
  let mask = 0n;
  for (const id of ids) mask |= 1n << BigInt(id);
  return { coreIds: ids, maskHex: `0x${mask.toString(16)}`, warnings };
}

/** 紧凑核心列表格式，如 [0,1,2,3,6] -> "0-3,6"，供 taskset 使用 */
export function formatCoreList(coreIds: number[]): string {
  const sorted = [...coreIds].sort((a, b) => a - b);
  const parts: string[] = [];
  let start: number | undefined;
  let prev: number | undefined;
  for (const id of sorted) {
    if (start === undefined || prev === undefined) {
      start = id;
      prev = id;
      continue;
    }
    if (id === prev + 1) {
      prev = id;
      continue;
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = id;
    prev = id;
  }
  if (start !== undefined && prev !== undefined) parts.push(start === prev ? `${start}` : `${start}-${prev}`);
  return parts.join(',');
}

/**
 * Linux 下通过 taskset 前缀实现 CPU 亲和性：返回要放在 java 之前的参数（不含 taskset 本身）。
 * 其它平台返回空数组（Windows 在进程启动后由 applyProcessTuning 设置 ProcessorAffinity）。
 */
export function linuxAffinityPrefix(cpu: CpuProfile | undefined, probe: SystemProbe): { tasksetPrefix: string[]; selection: AffinitySelection } {
  const selection = parseAffinity(cpu?.affinity, probe.logicalCores);
  if (probe.os !== 'linux' || selection.coreIds.length === 0 || selection.coreIds.length === probe.logicalCores) {
    return { tasksetPrefix: [], selection };
  }
  return { tasksetPrefix: ['taskset', '-c', formatCoreList(selection.coreIds)], selection };
}

function runPowerShell(script: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 5000, windowsHide: true },
      (err, _stdout, stderr) => {
        if (err) {
          resolve(`${stderr}\n${err.message}`.trim());
          return;
        }
        resolve(undefined);
      },
    );
  });
}

export interface ProcessTuningResult {
  applied: string[];
  warnings: string[];
}

/**
 * 进程启动后的操作系统级调优（尽力而为，永不抛出）：
 * - Windows：设置 ProcessorAffinity 与 PriorityClass
 * - Linux：亲和性已由 taskset 前缀完成；非 normal 优先级需要特权，警告后忽略
 * - macOS：不支持 CPU 亲和性与优先级设置，警告后忽略
 */
export async function applyProcessTuning(
  pid: number | undefined,
  cpu: CpuProfile | undefined,
  probe: SystemProbe,
): Promise<ProcessTuningResult> {
  const applied: string[] = [];
  const warnings: string[] = [];
  if (!pid) return { applied, warnings };
  const selection = parseAffinity(cpu?.affinity, probe.logicalCores);
  warnings.push(...selection.warnings);
  const priority = cpu?.priority ?? 'normal';

  if (probe.os === 'windows') {
    const scriptParts = [`$ErrorActionPreference='Stop'`, `$p = Get-Process -Id ${pid} -ErrorAction Stop`];
    if (selection.coreIds.length > 0 && selection.coreIds.length < probe.logicalCores && selection.maskHex) {
      scriptParts.push(`$p.ProcessorAffinity = [IntPtr]${selection.maskHex}`);
    }
    if (priority !== 'normal') {
      scriptParts.push(`$p.PriorityClass = '${priority === 'aboveNormal' ? 'AboveNormal' : 'High'}'`);
    }
    if (scriptParts.length === 1) return { applied, warnings };
    const err = await runPowerShell(scriptParts.join('; '));
    if (err) {
      warnings.push(`无法在 Windows 上设置进程亲和性/优先级（${err.split('\n')[0] ?? '未知错误'}）。`);
    } else {
      if (selection.coreIds.length > 0) applied.push(`CPU 亲和性核心 ${formatCoreList(selection.coreIds)}（Windows ProcessorAffinity）`);
      if (priority !== 'normal') applied.push(`进程优先级 ${priority}`);
    }
    return { applied, warnings };
  }

  if (probe.os === 'linux') {
    if (selection.coreIds.length > 0 && selection.coreIds.length < probe.logicalCores) {
      applied.push(`CPU 亲和性核心 ${formatCoreList(selection.coreIds)}（taskset 前缀）`);
    }
    if (priority !== 'normal') {
      warnings.push('Linux 下提升进程优先级需要 privileges/ulimit，QCL 未自动执行（亲和性依然生效）。');
    }
    return { applied, warnings };
  }

  if (selection.coreIds.length > 0) warnings.push('macOS 不支持 CPU 亲和性设置，已忽略 affinity。');
  if (priority !== 'normal') warnings.push('macOS 不支持设置进程优先级，已忽略 priority。');
  return { applied, warnings };
}
