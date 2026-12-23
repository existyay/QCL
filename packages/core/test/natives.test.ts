import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { extractNatives, LauncherError, type NativeJar } from '@qcl/core';

function makeTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeNativeJar(file: string, entries: Record<string, string>): void {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(entries)) zip.addFile(name, Buffer.from(content, 'utf8'));
  zip.writeZip(file);
}

test('extractNatives：跳过 META-INF/ 与排除项，清理目标目录并防 zip-slip', (t) => {
  const tmp = makeTmp('vega-natives-test-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const jarPath = path.join(tmp, 'natives.jar');
  makeNativeJar(jarPath, {
    'lwjgl.dll': 'native-binary',
    'sub/extra.so': 'lib',
    'META-INF/MANIFEST.MF': 'manifest',
    'about.html': 'html',
  });
  // AdmZip 在写入时会把 '../' 规范化掉，这里直接篡改 zip 字节里的文件名，构造真实的 zip-slip 条目
  const evilZipPath = path.join(tmp, 'evil.jar');
  {
    const z = new AdmZip();
    z.addFile('xxxxxxx.dll', Buffer.from('evil', 'utf8'));
    z.writeZip(evilZipPath);
    const raw = fs.readFileSync(evilZipPath).toString('latin1');
    fs.writeFileSync(evilZipPath, Buffer.from(raw.split('xxxxxxx.dll').join('../evil.txt'), 'latin1'));
  }
  const target = path.join(tmp, 'natives');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'stale.dll'), 'old');

  const warnings: string[] = [];
  const natives: NativeJar[] = [
    { name: 'demo:natives', path: jarPath, url: '', exclude: ['META-INF/', 'about.html'] },
    { name: 'demo:evil', path: evilZipPath, url: '', exclude: ['META-INF/'] },
  ];
  const count = extractNatives(natives, target, { clean: true, onWarn: (m) => warnings.push(m) });

  assert.equal(count, 2);
  assert.equal(fs.existsSync(path.join(target, 'lwjgl.dll')), true);
  assert.equal(fs.readFileSync(path.join(target, 'sub', 'extra.so'), 'utf8'), 'lib');
  assert.equal(fs.existsSync(path.join(target, 'META-INF')), false);
  assert.equal(fs.existsSync(path.join(target, 'about.html')), false);
  assert.equal(fs.existsSync(path.join(target, 'stale.dll')), false, 'clean 模式应清空旧 natives');
  assert.equal(fs.existsSync(path.join(tmp, 'evil.txt')), false);
  assert.ok(warnings.some((w) => w.includes('越界')), '越界条目应该给出警告');
});

test('extractNatives：缺失的 natives jar 报 NATIVE_JAR_MISSING', (t) => {
  const tmp = makeTmp('vega-natives-missing-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  assert.throws(
    () => extractNatives([{ name: 'x:y', path: path.join(tmp, 'nope.jar'), url: '', exclude: [] }], path.join(tmp, 'natives')),
    (err: unknown) => err instanceof LauncherError && err.code === 'NATIVE_JAR_MISSING',
  );
});

test('extractNatives：clean=false 保留已有文件', (t) => {
  const tmp = makeTmp('vega-natives-keep-');
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const jarPath = path.join(tmp, 'n.jar');
  makeNativeJar(jarPath, { 'new.dll': 'n' });
  const target = path.join(tmp, 'natives');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'keep.dll'), 'k');
  extractNatives([{ name: 'x', path: jarPath, url: '', exclude: [] }], target, { clean: false });
  assert.equal(fs.existsSync(path.join(target, 'keep.dll')), true);
  assert.equal(fs.existsSync(path.join(target, 'new.dll')), true);
});
