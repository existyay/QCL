import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { assertDownloadSuccess, downloadAll, sha1Hex, LauncherError } from '@qcl/core';

interface ServerHandle {
  base: string;
  close: () => Promise<void>;
}

async function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse, body?: Buffer) => void): Promise<ServerHandle> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => handler(req, res, Buffer.concat(chunks)));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function tmpDir(t: { after: (fn: () => void | Promise<void>) => void }): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vega-dl-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

function payload(size: number, seed: string): Buffer {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) buf[i] = (seed.charCodeAt(i % seed.length) + i * 31) % 256;
  return buf;
}

test('downloadAll：并发受限、SHA-1/大小校验、二次运行跳过已完成文件', async (t) => {
  const files = new Map<string, Buffer>();
  for (let i = 0; i < 8; i++) files.set(`/f${i}.bin`, payload(16_384 + i * 100, `file-${i}`));
  let active = 0;
  let maxActive = 0;
  const server = await startServer((req, res) => {
    const file = files.get(req.url ?? '');
    if (!file) {
      res.writeHead(404).end('missing');
      return;
    }
    active++;
    maxActive = Math.max(maxActive, active);
    setTimeout(() => {
      res.writeHead(200, { 'Content-Length': String(file.length) });
      res.end(file);
      active--;
    }, 25);
  });
  t.after(() => server.close());
  const dir = await tmpDir(t);

  const tasks = [...files.entries()].map(([urlPath, buf]) => ({
    url: `${server.base}${urlPath}`,
    dest: path.join(dir, urlPath.slice(1)),
    sha1: sha1Hex(buf),
    size: buf.length,
  }));
  const progressEvents: number[] = [];
  const report = await downloadAll(tasks, {
    concurrency: 3,
    retries: 1,
    retryDelayMs: 5,
    onProgress: (p) => progressEvents.push(p.completed),
  });
  assert.equal(report.total, 8);
  assert.equal(report.completed, 8);
  assert.equal(report.failed.length, 0);
  assert.equal(report.skipped, 0);
  assert.ok(maxActive <= 3, `并发应 <= 3，实际 ${maxActive}`);
  assert.ok(maxActive >= 2, '应真实并发下载');
  for (const task of tasks) {
    const disk = await fs.readFile(task.dest);
    assert.equal(sha1Hex(disk), task.sha1);
  }
  assert.equal(progressEvents.at(-1), 8);

  // 第二次：全部命中本地校验，直接跳过且不再请求服务器
  const report2 = await downloadAll(tasks, { concurrency: 4 });
  assert.equal(report2.completed, 8);
  assert.equal(report2.skipped, 8);
  assert.equal(report2.bytesDownloaded, 0);
  assert.equal(report2.failed.length, 0);
});

test('downloadAll：.part 断点续传（Range 206）与服务器忽略 Range（200）两种情况', async (t) => {
  const file = payload(128 * 1024, 'resume');
  const hash = sha1Hex(file);
  let serverSupportsRange = true;
  const seenRanges: string[] = [];
  const server = await startServer((req, res) => {
    if (req.url !== '/big.bin') {
      res.writeHead(404).end();
      return;
    }
    const range = req.headers.range;
    if (range) seenRanges.push(String(range));
    if (serverSupportsRange && range) {
      const m = /bytes=(\d+)-/.exec(String(range));
      const start = m ? Number.parseInt(m[1]!, 10) : 0;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${file.length - 1}/${file.length}`,
        'Content-Length': String(file.length - start),
      });
      res.end(file.subarray(start));
      return;
    }
    res.writeHead(200, { 'Content-Length': String(file.length) });
    res.end(file);
  });
  t.after(() => server.close());
  const dir = await tmpDir(t);

  // 情况 A：支持 Range，已有 50 KB .part
  const destA = path.join(dir, 'a.bin');
  await fs.writeFile(`${destA}.part`, file.subarray(0, 50_000));
  const reportA = await downloadAll([{ url: `${server.base}/big.bin`, dest: destA, sha1: hash, size: file.length }], { concurrency: 1 });
  assert.equal(reportA.failed.length, 0, JSON.stringify(reportA.failed));
  assert.deepEqual(seenRanges, ['bytes=50000-']);
  assert.equal((await fs.readFile(destA)).equals(file), true);
  assert.equal(await fs.stat(`${destA}.part`).then(() => true, () => false), false, '完成后应清理 .part');

  // 情况 B：服务器忽略 Range 返回 200，应从 0 重新下载并覆盖 .part
  serverSupportsRange = false;
  const destB = path.join(dir, 'b.bin');
  await fs.writeFile(`${destB}.part`, file.subarray(0, 50_000));
  const reportB = await downloadAll([{ url: `${server.base}/big.bin`, dest: destB, sha1: hash, size: file.length }], { concurrency: 1 });
  assert.equal(reportB.failed.length, 0, JSON.stringify(reportB.failed));
  assert.equal((await fs.readFile(destB)).equals(file), true);
});

test('downloadAll：SHA-1 不匹配会失败且不留下目标文件；可重试后成功', async (t) => {
  const good = payload(4096, 'good');
  let requests = 0;
  let serveBad = true;
  const server = await startServer((req, res) => {
    requests++;
    if (req.url === '/flaky.bin' && requests === 1) {
      res.writeHead(500).end('boom');
      return;
    }
    res.writeHead(200, { 'Content-Length': String(good.length) });
    res.end(good);
  });
  t.after(() => server.close());
  const dir = await tmpDir(t);

  // 重试一次后成功（服务器第一次 500）
  const destRetry = path.join(dir, 'flaky.bin');
  const reportRetry = await downloadAll(
    [{ url: `${server.base}/flaky.bin`, dest: destRetry, sha1: sha1Hex(good), size: good.length }],
    { concurrency: 1, retries: 1, retryDelayMs: 5 },
  );
  assert.equal(reportRetry.failed.length, 0, JSON.stringify(reportRetry.failed));
  assert.equal((await fs.readFile(destRetry)).equals(good), true);
  assert.equal(requests, 2);

  // 哈希不匹配：内容正确长度但哈希错误，重试后仍失败
  serveBad = true;
  void serveBad;
  const destBad = path.join(dir, 'bad.bin');
  const reportBad = await downloadAll(
    [{ url: `${server.base}/flaky.bin`, dest: destBad, sha1: '0'.repeat(40), size: good.length }],
    { concurrency: 1, retries: 1, retryDelayMs: 5 },
  );
  assert.equal(reportBad.failed.length, 1);
  assert.match(reportBad.failed[0]!.error, /SHA-1 校验失败/);
  assert.equal(await fs.stat(destBad).then(() => true, () => false), false);
  assert.throws(
    () => assertDownloadSuccess(reportBad),
    (err: unknown) => err instanceof LauncherError && err.code === 'DOWNLOAD_FAILED',
  );
});

test('downloadAll：HTTP 404 重试后进入 failed，且不阻塞其它任务', async (t) => {
  const good = payload(2048, 'ok');
  let notFoundHits = 0;
  const server = await startServer((req, res) => {
    if (req.url === '/exists.bin') {
      res.writeHead(200, { 'Content-Length': String(good.length) });
      res.end(good);
      return;
    }
    notFoundHits++;
    res.writeHead(404).end('not found');
  });
  t.after(() => server.close());
  const dir = await tmpDir(t);
  const report = await downloadAll(
    [
      { url: `${server.base}/missing.bin`, dest: path.join(dir, 'missing.bin') },
      { url: `${server.base}/exists.bin`, dest: path.join(dir, 'exists.bin'), sha1: sha1Hex(good), size: good.length },
    ],
    { concurrency: 2, retries: 1, retryDelayMs: 5 },
  );
  assert.equal(report.completed, 1);
  assert.equal(report.failed.length, 1);
  assert.match(report.failed[0]!.error, /HTTP 404/);
  assert.equal(notFoundHits, 2);
  assert.equal((await fs.readFile(path.join(dir, 'exists.bin'))).equals(good), true);
});

test('downloadAll：本地大小不符的已有文件会重新下载', async (t) => {
  const good = payload(3000, 'resize');
  const server = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Length': String(good.length) });
    res.end(good);
  });
  t.after(() => server.close());
  const dir = await tmpDir(t);
  const dest = path.join(dir, 'file.bin');
  await fs.writeFile(dest, Buffer.alloc(10, 1));
  const report = await downloadAll([{ url: `${server.base}/x`, dest, size: good.length }], { concurrency: 1 });
  assert.equal(report.skipped, 0);
  assert.equal(report.failed.length, 0);
  assert.equal((await fs.readFile(dest)).equals(good), true);
});
