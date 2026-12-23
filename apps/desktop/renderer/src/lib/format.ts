export function fmtMb(mb: number): string {
  if (!Number.isFinite(mb)) return '—';
  if (mb >= 1024) return `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB`;
  return `${Math.round(mb)} MB`;
}

export function fmtBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function fmtCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return String(value);
}

export function fmtDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} 分 ${seconds % 60} 秒`;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const STAGE_LABELS: Record<string, string> = {
  manifest: '版本清单',
  'version-json': '版本 JSON',
  client: '客户端 jar',
  libraries: '依赖库 / natives',
  assets: '资源文件',
  done: '完成',
};

export function gcName(gc: string): string {
  const map: Record<string, string> = {
    auto: '自动',
    g1: 'G1GC',
    zgc: 'ZGC',
    shenandoah: 'Shenandoah',
    parallel: 'ParallelGC',
    serial: 'SerialGC',
  };
  return map[gc] ?? gc;
}

export const PACK_LABELS: Record<string, string> = {
  vanilla: '原版',
  light: '轻量',
  heavy: '大型',
  insane: '超大型',
  mega: '巨型',
};

export const ALLOCATION_LABELS: Record<string, string> = {
  conservative: '保守',
  balanced: '均衡',
  aggressive: '激进',
};

export function allocationHint(mode: string): string {
  if (mode === 'conservative') return '省资源 · 关闭预触';
  if (mode === 'balanced') return '默认 · 自动 GC';
  return '堆上浮 25% · 预触';
}
