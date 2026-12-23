import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileSize, sha1File } from './hash';
import { LauncherError } from './types';

export interface DownloadTask {
  url: string;
  dest: string;
  sha1?: string;
  size?: number;
  label?: string;
}

export interface DownloadProgress {
  total: number;
  completed: number;
  failed: number;
  active: number;
  bytesDone: number;
  bytesTotal: number;
}

export interface DownloadFailure {
  task: DownloadTask;
  error: string;
}

export interface DownloadReport {
  total: number;
  completed: number;
  skipped: number;
  failed: DownloadFailure[];
  bytesDownloaded: number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface DownloadOptions {
  concurrency?: number;
  retries?: number;
  /** 测试注入；默认使用全局 fetch */
  fetchImpl?: FetchLike;
  onProgress?: (p: DownloadProgress) => void;
  retryDelayMs?: number;
}

interface TaskState {
  task: DownloadTask;
  done: boolean;
  failed: boolean;
  bytes: number;
}

async function isValidExisting(task: DownloadTask): Promise<boolean> {
  const size = await fileSize(task.dest);
  if (size === undefined) return false;
  if (task.size !== undefined && size !== task.size) return false;
  if (task.sha1) return (await sha1File(task.dest)) === task.sha1.toLowerCase();
  // 没有 sha1 也没有 size 时无法确认完整性，重新下载
  return task.size !== undefined;
}

async function removeIfExists(p: string): Promise<void> {
  await fsp.rm(p, { force: true });
}

/**
 * 单任务下载：断点续传（.part + Range 206）、SHA-1/大小校验、失败重试、原子 rename。
 * 返回实际下载的字节数（已存在且校验通过时直接跳过，返回 -1 表示跳过）。
 */
async function downloadOne(
  task: DownloadTask,
  options: { fetchImpl: FetchLike; retries: number; retryDelayMs: number; onBytes: (n: number) => void },
): Promise<number> {
  const dest = path.resolve(task.dest);
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  if (await isValidExisting({ ...task, dest })) return -1;

  const part = `${dest}.part`;
  let lastError: unknown;
  for (let attempt = 0; attempt <= options.retries; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, options.retryDelayMs * attempt));
    }
    try {
      let offset = 0;
      const partSize = await fileSize(part);
      if (partSize !== undefined && partSize > 0) {
        if (task.size !== undefined && partSize >= task.size) {
          await removeIfExists(part);
        } else {
          offset = partSize;
        }
      }
      const headers: Record<string, string> = {};
      if (offset > 0) headers.Range = `bytes=${offset}-`;
      const res = await options.fetchImpl(task.url, { headers });
      if (!res.ok) {
        if (res.status === 416 && offset > 0) {
          // 服务器不接受续传范围：清掉 .part，下一轮从 0 开始
          await removeIfExists(part);
        }
        throw new LauncherError(`下载失败 HTTP ${res.status}: ${task.url}`, 'DOWNLOAD_HTTP_ERROR');
      }
      const resuming = offset > 0 && res.status === 206;
      if (offset > 0 && !resuming) offset = 0;
      if (!res.body) {
        throw new LauncherError(`下载失败（空响应体）: ${task.url}`, 'DOWNLOAD_EMPTY_BODY');
      }

      const ws = fs.createWriteStream(part, { flags: resuming ? 'r+' : 'w', start: resuming ? offset : 0 });
      const writeError = new Promise<never>((_resolve, reject) => ws.on('error', reject));
      let received = 0;
      try {
        const reader = (res.body as ReadableStream<Uint8Array>).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            received += value.byteLength;
            options.onBytes(value.byteLength);
            if (!ws.write(value)) {
              await new Promise<void>((resolve, reject) => {
                const onDrain = (): void => {
                  ws.off('error', onError);
                  resolve();
                };
                const onError = (err: Error): void => {
                  ws.off('drain', onDrain);
                  reject(err);
                };
                ws.once('drain', onDrain);
                ws.once('error', onError);
              });
            }
          }
        }
        await Promise.race([
          new Promise<void>((resolve, reject) => {
            ws.once('finish', resolve);
            ws.once('error', reject);
            ws.end();
          }),
          writeError,
        ]);
      } catch (err) {
        ws.destroy();
        throw err;
      }

      const finalSize = await fileSize(part);
      if (task.size !== undefined && finalSize !== task.size) {
        throw new LauncherError(
          `文件大小不符: ${task.dest} 期望 ${task.size} 实际 ${finalSize ?? '缺失'}`,
          'DOWNLOAD_SIZE_MISMATCH',
        );
      }
      if (task.sha1) {
        const actual = await sha1File(part);
        if (actual !== task.sha1.toLowerCase()) {
          await removeIfExists(part);
          throw new LauncherError(
            `SHA-1 校验失败: ${task.dest} 期望 ${task.sha1} 实际 ${actual}`,
            'DOWNLOAD_HASH_MISMATCH',
          );
        }
      } else if (task.size === undefined && received === 0 && finalSize === 0) {
        // 空文件且没有大小/哈希约束：接受（极少见），但不重试
      }
      await removeIfExists(dest);
      await fsp.rename(part, dest);
      return received + (resuming ? offset : 0);
    } catch (err) {
      lastError = err;
      if (attempt === options.retries) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/**
 * 并发下载器。下载失败不会中断其他任务；结果通过 DownloadReport.failed 返回。
 */
export async function downloadAll(tasks: DownloadTask[], options: DownloadOptions = {}): Promise<DownloadReport> {
  const concurrency = Math.max(1, options.concurrency ?? 16);
  const retries = Math.max(0, options.retries ?? 2);
  const retryDelayMs = options.retryDelayMs ?? 150;
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  const states: TaskState[] = tasks.map((task) => ({ task, done: false, failed: false, bytes: 0 }));
  const bytesTotal = tasks.reduce((sum, t) => sum + (t.size ?? 0), 0);
  let completed = 0;
  let skipped = 0;
  let failed = 0;
  let active = 0;
  let bytesDone = 0;
  let bytesDownloaded = 0;
  const failures: DownloadFailure[] = [];

  const emit = (): void => {
    options.onProgress?.({ total: states.length, completed, failed, active, bytesDone, bytesTotal });
  };
  emit();

  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const idx = next++;
      const state = states[idx];
      if (!state) return;
      active++;
      emit();
      try {
        const bytes = await downloadOne(state.task, {
          fetchImpl,
          retries,
          retryDelayMs,
          onBytes: (n) => {
            bytesDone += n;
            bytesDownloaded += n;
            emit();
          },
        });
        if (bytes < 0) {
          skipped++;
          state.bytes = state.task.size ?? 0;
          bytesDone += state.bytes;
        } else {
          state.bytes = bytes;
        }
        completed++;
        state.done = true;
      } catch (err) {
        failed++;
        state.failed = true;
        failures.push({ task: state.task, error: err instanceof Error ? err.message : String(err) });
      } finally {
        active--;
        emit();
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, states.length) }, () => worker()));
  emit();
  return {
    total: states.length,
    completed,
    skipped,
    failed: failures,
    bytesDownloaded,
  };
}

export function assertDownloadSuccess(report: DownloadReport): void {
  if (report.failed.length === 0) return;
  const first = report.failed.slice(0, 5).map((f) => `${f.task.label ?? f.task.url}: ${f.error}`).join('; ');
  throw new LauncherError(
    `${report.failed.length}/${report.total} 个文件下载失败（${first}）`,
    'DOWNLOAD_FAILED',
  );
}
