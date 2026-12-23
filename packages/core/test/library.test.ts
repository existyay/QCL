import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLibraries, parseMavenCoordinate, mavenPath, mavenUrl, type RuleContext, type Library } from '@qcl/core';

const win: RuleContext = { os: 'windows', osVersion: '10.0.22631', arch: 'x64', features: {} };
const linux: RuleContext = { os: 'linux', osVersion: '6.8.0', arch: 'x64', features: {} };

test('Maven 坐标解析与路径推导', () => {
  const coord = parseMavenCoordinate('com.mojang:brigadier:1.3.10');
  assert.deepEqual({ ...coord, raw: undefined }, {
    group: 'com.mojang', artifact: 'brigadier', version: '1.3.10', classifier: undefined, extension: 'jar', raw: undefined,
  });
  assert.equal(mavenPath(coord), 'com/mojang/brigadier/1.3.10/brigadier-1.3.10.jar');

  const native = parseMavenCoordinate('org.lwjgl:lwjgl:3.3.3:natives-windows');
  assert.equal(native.classifier, 'natives-windows');
  assert.equal(mavenPath(native), 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar');

  const zip = parseMavenCoordinate('com.example:data:1.0:linux@zip');
  assert.equal(zip.classifier, 'linux');
  assert.equal(zip.extension, 'zip');
  assert.equal(mavenPath(zip), 'com/example/data/1.0/data-1.0-linux.zip');

  assert.throws(() => parseMavenCoordinate('bad'), /无法解析 Maven 坐标/);
  assert.equal(mavenUrl('https://maven.fabricmc.net', 'net.fabricmc:fabric-loader:0.15.11'), 'https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.15.11/fabric-loader-0.15.11.jar');
});

test('库 artifact：优先 downloads.artifact，否则用坐标 + 仓库基址推导', () => {
  const libs: Library[] = [
    {
      name: 'com.mojang:brigadier:1.3.10',
      downloads: { artifact: { path: 'com/mojang/brigadier/1.3.10/brigadier-1.3.10.jar', url: 'https://libraries.minecraft.net/com/mojang/brigadier/1.3.10/brigadier-1.3.10.jar', sha1: '11', size: 100 } },
    },
    { name: 'net.fabricmc:fabric-loader:0.15.11', url: 'https://maven.fabricmc.net/' },
    { name: 'com.example:derived:2.0' },
  ];
  const res = resolveLibraries(libs, win);
  assert.equal(res.classpath.length, 3);
  assert.equal(res.classpath[0]?.url, 'https://libraries.minecraft.net/com/mojang/brigadier/1.3.10/brigadier-1.3.10.jar');
  assert.equal(res.classpath[1]?.url, 'https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.15.11/fabric-loader-0.15.11.jar');
  assert.equal(res.classpath[2]?.url, 'https://libraries.minecraft.net/com/example/derived/2.0/derived-2.0.jar');
  assert.equal(res.nativeJars.length, 0);
});

test('规则过滤：不允许的库进入 skippedByRules', () => {
  const libs: Library[] = [
    { name: 'org.lwjgl:lwjgl:3.3.3', rules: [{ action: 'allow', os: { name: 'windows' } }] },
    { name: 'com.example:all:1.0' },
  ];
  const winRes = resolveLibraries(libs, win);
  assert.deepEqual(winRes.classpath.map((a) => a.name), ['org.lwjgl:lwjgl:3.3.3', 'com.example:all:1.0']);
  const linuxRes = resolveLibraries(libs, linux);
  assert.deepEqual(linuxRes.classpath.map((a) => a.name), ['com.example:all:1.0']);
  assert.deepEqual(linuxRes.skippedByRules, ['org.lwjgl:lwjgl:3.3.3']);
});

test('新版 natives classifier 库（1.19+）：按 OS 规则进入 classpath 并解压', () => {
  const libs: Library[] = [
    {
      name: 'org.lwjgl:lwjgl:3.3.3:natives-windows',
      rules: [{ action: 'allow', os: { name: 'windows' } }],
      downloads: {
        artifact: {
          path: 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar',
          url: 'https://libraries.minecraft.net/org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar',
          sha1: 'aa',
          size: 200,
        },
      },
    },
    {
      name: 'org.lwjgl:lwjgl:3.3.3:natives-linux',
      rules: [{ action: 'allow', os: { name: 'linux' } }],
      downloads: {
        artifact: {
          path: 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-linux.jar',
          url: 'https://libraries.minecraft.net/org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-linux.jar',
          sha1: 'bb',
          size: 200,
        },
      },
    },
  ];
  const winRes = resolveLibraries(libs, win);
  assert.equal(winRes.nativeJars.length, 1);
  assert.equal(winRes.nativeJars[0]?.path, 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-windows.jar');
  assert.deepEqual(winRes.nativeJars[0]?.exclude, ['META-INF/']);
  assert.equal(winRes.classpath.length, 1);
  assert.equal(winRes.classpath[0]?.isNative, true);
  assert.equal(winRes.downloads.length, 1);

  const linuxRes = resolveLibraries(libs, linux);
  assert.equal(linuxRes.nativeJars.length, 1);
  assert.equal(linuxRes.nativeJars[0]?.path, 'org/lwjgl/lwjgl/3.3.3/lwjgl-3.3.3-natives-linux.jar');
  assert.equal(linuxRes.classpath.some((a) => a.path.includes('natives-windows')), false);
});

test('旧版 natives map + classifiers：主 jar 进 classpath，natives jar 进入解压列表且不重复', () => {
  const lib: Library = {
    name: 'org.lwjgl.lwjgl:lwjgl-platform:2.9.4',
    natives: { windows: 'natives-windows', linux: 'natives-linux', osx: 'natives-osx' },
    extract: { exclude: ['META-INF/', 'about.html'] },
    downloads: {
      artifact: {
        path: 'org/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4.jar',
        url: 'https://libraries.minecraft.net/org/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4.jar',
        sha1: 'main',
      },
      classifiers: {
        'natives-windows': {
          path: 'org/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-windows.jar',
          url: 'https://libraries.minecraft.net/org/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-windows.jar',
          sha1: 'win',
          size: 300,
        },
        'natives-linux': {
          path: 'org/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-linux.jar',
          url: 'https://libraries.minecraft.net/org/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-linux.jar',
          sha1: 'linux',
        },
      },
    },
  };
  const res = resolveLibraries([lib], win);
  assert.equal(res.classpath.length, 1);
  assert.equal(res.classpath[0]?.path, 'org/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4.jar');
  assert.equal(res.nativeJars.length, 1);
  assert.equal(res.nativeJars[0]?.path, 'org/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-windows.jar');
  assert.deepEqual(res.nativeJars[0]?.exclude, ['META-INF/', 'about.html']);
  assert.equal(res.downloads.length, 2);
  assert.equal(new Set(res.downloads.map((d) => d.path)).size, 2);
});

test('相同路径的库不会在 classpath 中重复', () => {
  const lib: Library = {
    name: 'com.example:dup:1.0',
    downloads: { artifact: { path: 'com/example/dup/1.0/dup-1.0.jar', url: 'https://example.invalid/dup.jar' } },
  };
  const res = resolveLibraries([lib, { ...lib }], win);
  assert.equal(res.classpath.length, 1);
});
