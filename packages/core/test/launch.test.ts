import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assembleLaunchArgs,
  ensureJvmFlagDirectories,
  filterConflictingJvmArgs,
  formatCommandLine,
  redactArgs,
} from '@qcl/core';

test('filterConflictingJvmArgs：剥离版本 JSON 注入的内存/GC 冲突参数，保留 -D 与模块参数', () => {
  const input = [
    '-Xmx2G',
    '-Xms512m',
    '-Xss1m',
    '-XX:+UseG1GC',
    '-XX:+UseZGC',
    '-XX:MaxGCPauseMillis=200',
    '-XX:+AlwaysPreTouch',
    '-XX:+UseStringDeduplication',
    '-XX:ParallelGCThreads=2',
    '-XX:SharedArchiveFile=C:/x.jsa',
    '-XX:+AutoCreateSharedArchive',
    '-Xshare:auto',
    '-Djava.library.path=/libs',
    '--add-opens',
    'java.base/java.lang=ALL-UNNAMED',
    '--launchTarget',
    'forgeclient',
  ];
  const filtered = filterConflictingJvmArgs(input);
  assert.deepEqual(filtered, [
    '-Djava.library.path=/libs',
    '--add-opens',
    'java.base/java.lang=ALL-UNNAMED',
    '--launchTarget',
    'forgeclient',
  ]);
});

test('assembleLaunchArgs：版本参数在前、调优参数在后、主类与游戏参数收尾；缺少 -cp 时自动补齐', () => {
  const args = assembleLaunchArgs({
    versionJvmArgs: ['-Dfabric=true', '-Xmx999m', '-cp', 'VERSION_CP'],
    tuningJvmArgs: ['-Xmx8192m', '-XX:+UseG1GC'],
    mainClass: 'demo.Main',
    gameArgs: ['--username', 'Steve'],
    classpath: ['C:/a.jar', 'C:/b.jar'],
  });
  assert.deepEqual(args, ['-Dfabric=true', '-cp', 'VERSION_CP', '-Xmx8192m', '-XX:+UseG1GC', 'demo.Main', '--username', 'Steve']);
  // 有 -cp 时不再追加
  assert.equal(args.filter((a) => a === '-cp').length, 1);

  const noCp = assembleLaunchArgs({
    versionJvmArgs: ['-Dfabric=true'],
    tuningJvmArgs: ['-Xmx4096m'],
    mainClass: 'demo.Main',
    gameArgs: [],
    classpath: ['C:/a.jar', 'C:/b.jar'],
  });
  assert.deepEqual(noCp, ['-Dfabric=true', '-cp', process.platform === 'win32' ? 'C:/a.jar;C:/b.jar' : 'C:/a.jar:C:/b.jar', '-Xmx4096m', 'demo.Main']);

  const keepConflicts = assembleLaunchArgs({
    versionJvmArgs: ['-Xmx999m'],
    tuningJvmArgs: [],
    mainClass: 'demo.Main',
    gameArgs: [],
    classpath: [],
    stripConflicts: false,
  });
  assert.equal(keepConflicts.includes('-Xmx999m'), true);
});

test('redactArgs：访问令牌等敏感值不会出现在可展示的命令行里', () => {
  const args = ['--accessToken', 'secret-token-123', '--uuid', 'abc', '--width', '0'];
  const redacted = redactArgs(args, ['secret-token-123', '0']);
  assert.deepEqual(redacted, ['--accessToken', '***', '--uuid', 'abc', '--width', '***']);
  assert.equal(formatCommandLine('C:/Program Files/Java/bin/java.exe', ['-Dx=1', '--username', 'a b']), '"C:/Program Files/Java/bin/java.exe" -Dx=1 --username "a b"');
});

test('ensureJvmFlagDirectories：自动创建 CDS 归档父目录（缺失目录会让 JVM 退出时崩溃）', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-cds-dir-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const archive = path.join(tmp, 'nested', 'cds', 'x.jsa');
  ensureJvmFlagDirectories([`-XX:SharedArchiveFile=${archive}`, '-Xmx1G']);
  assert.equal(fs.existsSync(path.dirname(archive)), true);
  const archive2 = path.join(tmp, 'archive-elsewhere', 'y.jsa');
  ensureJvmFlagDirectories([`-XX:ArchiveClassesAtExit=${archive2}`]);
  assert.equal(fs.existsSync(path.dirname(archive2)), true);
  // 不相关参数不应创建任何目录
  ensureJvmFlagDirectories(['-Djava.library.path=/nope', '-Xmx2G']);
});
