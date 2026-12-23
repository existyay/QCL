import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildArguments,
  buildPlaceholderMap,
  buildRuleContext,
  tokenizeLegacyArguments,
  substitutePlaceholders,
  LauncherError,
  offlineAuth,
  type ArgumentContext,
  type VersionJson,
} from '@qcl/core';

const version: VersionJson = {
  id: '1.21.1',
  type: 'release',
  mainClass: 'net.minecraft.client.main.Main',
  assetIndex: { id: '17' },
  libraries: [],
  arguments: {
    game: [
      '--username', '${auth_player_name}',
      '--version', '${version_name}',
      '--gameDir', '${game_directory}',
      '--assetsDir', '${assets_root}',
      '--assetIndex', '${assets_index_name}',
      '--uuid', '${auth_uuid}',
      '--accessToken', '${auth_access_token}',
      '--userType', '${user_type}',
      '--versionType', '${version_type}',
      {
        rules: [{ action: 'allow', features: { has_custom_resolution: true } }],
        value: ['--width', '${resolution_width}', '--height', '${resolution_height}'],
      },
      { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' },
      { rules: [{ action: 'allow', os: { name: 'osx' } }], value: '--macos-only' },
      { rules: [{ action: 'allow', os: { name: 'windows' } }], value: '--windows-only' },
    ],
    jvm: [
      '-Djava.library.path=${natives_directory}',
      '-Dminecraft.launcher.brand=${launcher_name}',
      '-Dminecraft.launcher.version=${launcher_version}',
      '-cp', '${classpath}',
    ],
  },
  logging: { client: { argument: '-Dlog4j.configurationFile=${path}', file: { id: 'client-1.12.xml', url: 'https://example.invalid/log.xml' } } },
};

function makeCtx(over: Partial<ArgumentContext> = {}): ArgumentContext {
  return {
    version,
    gameDir: 'C:\\Games\\.minecraft',
    assetsDir: 'C:\\Games\\.minecraft\\assets',
    nativesDir: 'C:\\Games\\.minecraft\\versions\\1.21.1\\natives',
    classpath: ['C:\\a.jar', 'C:\\b.jar'],
    libraryDirectory: 'C:\\Games\\.minecraft\\libraries',
    auth: offlineAuth('Steve'),
    launcherName: 'QCL',
    launcherVersion: '1.0.0',
    ...over,
  };
}

const winRule = { os: 'windows' as const, osVersion: '10.0.22631', arch: 'x64', features: {} };

test('现代参数：占位符替换、规则过滤、平台参数选择', () => {
  const built = buildArguments({ ...makeCtx({ ruleContext: winRule }) });
  const game = built.gameArgs;
  assert.deepEqual(game.slice(0, 12), [
    '--username', 'Steve',
    '--version', '1.21.1',
    '--gameDir', 'C:\\Games\\.minecraft',
    '--assetsDir', 'C:\\Games\\.minecraft\\assets',
    '--assetIndex', '17',
    '--uuid', offlineAuth('Steve').uuid,
  ]);
  assert.ok(game.includes('--accessToken'));
  assert.ok(game.includes('--versionType') && game.includes('release'));
  assert.equal(game.includes('--demo'), false);
  assert.equal(game.includes('--macos-only'), false);
  assert.ok(game.includes('--windows-only'));
  assert.equal(game.includes('--width'), false, '无自定义分辨率时不应出现 --width');

  assert.deepEqual(built.jvmArgs.slice(0, 3), [
    '-Djava.library.path=C:\\Games\\.minecraft\\versions\\1.21.1\\natives',
    '-Dminecraft.launcher.brand=QCL',
    '-Dminecraft.launcher.version=1.0.0',
  ]);
  assert.deepEqual(built.jvmArgs.slice(3, 5), ['-cp', 'C:\\a.jar;C:\\b.jar']);
  // 有 logging 配置但没有提供路径时不追加 log4j 参数
  assert.equal(built.jvmArgs.some((a) => a.startsWith('-Dlog4j')), false);
});

test('现代参数：自定义分辨率与 demo 规则生效，log4j 路径注入', () => {
  const built = buildArguments({
    ...makeCtx({
      ruleContext: { ...winRule, os: 'linux' },
      resolution: { width: 2560, height: 1440 },
      demo: true,
      log4jConfigPath: 'C:\\Games\\.minecraft\\assets\\log_configs\\client-1.12.xml',
    }),
  });
  const game = built.gameArgs;
  const i = game.indexOf('--width');
  assert.ok(i >= 0);
  assert.equal(game[i + 1], '2560');
  assert.equal(game[i + 2], '--height');
  assert.equal(game[i + 3], '1440');
  assert.ok(game.includes('--demo'));
  assert.equal(game.includes('--windows-only'), false);
  assert.ok(built.jvmArgs.includes('-Dlog4j.configurationFile=C:\\Games\\.minecraft\\assets\\log_configs\\client-1.12.xml'));
});

test('旧版 minecraftArguments：先分词再替换，用户名里的空格不会注入额外参数', () => {
  const legacy: VersionJson = {
    id: '1.8.9',
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    minecraftArguments: '--username ${auth_player_name} --version ${version_name} --session ${auth_session} --userProperties ${user_properties} --uuid ${auth_uuid} --accessToken ${auth_access_token} --userType ${user_type} --assetsDir ${game_assets} --assetIndex ${assets_index_name}',
    libraries: [],
  };
  const auth = offlineAuth('Steve');
  auth.username = 'a b'; // 直接构造含空格用户名，验证不会被拆成两个 token
  const built = buildArguments({
    ...makeCtx({ version: legacy, auth, ruleContext: winRule }),
  });
  const idx = built.gameArgs.indexOf('--username');
  assert.equal(built.gameArgs[idx + 1], 'a b');
  assert.equal(built.gameArgs.length, 18);
  assert.ok(built.gameArgs.includes('--session'));
  assert.ok(built.gameArgs.includes(`token:${auth.accessToken}:${auth.uuid}`));
  assert.ok(built.gameArgs.includes('--userProperties'));
  assert.equal(built.jvmArgs.length, 0);
});

test('tokenizeLegacyArguments 支持引号与转义', () => {
  assert.deepEqual(tokenizeLegacyArguments('--username ${auth_player_name} --title "Hello World" --x "a \\"b\\""'), [
    '--username', '${auth_player_name}', '--title', 'Hello World', '--x', 'a "b"',
  ]);
});

test('未知占位符抛出 ARG_UNKNOWN_PLACEHOLDER', () => {
  const bad: VersionJson = {
    id: 'bad',
    mainClass: 'x.Main',
    libraries: [],
    arguments: { game: ['--foo', '${does_not_exist}'] },
  };
  assert.throws(
    () => buildArguments({ ...makeCtx({ version: bad, ruleContext: winRule }) }),
    (err: unknown) => err instanceof LauncherError && err.code === 'ARG_UNKNOWN_PLACEHOLDER',
  );
});

test('占位符映射完整且 classpath_separator 随平台变化', () => {
  const ctx = makeCtx({ ruleContext: winRule, resolution: { width: 800, height: 600 } });
  const rc = buildRuleContext(ctx);
  const map = buildPlaceholderMap(ctx, rc);
  assert.equal(map.auth_session, `token:${ctx.auth.accessToken}:${ctx.auth.uuid}`);
  assert.equal(map.user_properties, '{}');
  assert.equal(map.classpath_separator, process.platform === 'win32' ? ';' : ':');
  assert.equal(map.resolution_width, '800');
  assert.equal(map.library_directory, ctx.libraryDirectory);
  assert.equal(map.has_custom_resolution, undefined);
  assert.equal(rc.features.has_custom_resolution, true);
  assert.equal(substitutePlaceholders('x-${version_name}-${assets_index_name}', map), 'x-1.21.1-17');
});
