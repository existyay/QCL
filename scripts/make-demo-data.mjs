import fs from 'node:fs';
import path from 'node:path';

/**
 * 生成用于本地演示/截图/UI 回归的假实例数据（不会触碰真实 .minecraft）。
 * 用法: node scripts/make-demo-data.mjs [baseDir]
 */
const baseDir = path.resolve(process.argv[2] ?? '.qcl-demo');
const gameDir = path.join(baseDir, 'game');
const dataDir = path.join(baseDir, 'data');
fs.rmSync(baseDir, { recursive: true, force: true });
fs.mkdirSync(path.join(gameDir, 'versions'), { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });

function writeVersion(id, options) {
  const dir = path.join(gameDir, 'versions', id);
  fs.mkdirSync(dir, { recursive: true });
  const json = {
    id,
    type: 'release',
    mainClass: options.mainClass,
    javaVersion: { majorVersion: options.java },
    releaseTime: options.releaseTime,
    assetIndex: { id: '17' },
    libraries: options.libraries,
    arguments: {
      game: ['--username', '${auth_player_name}', '--version', '${version_name}', '--gameDir', '${game_directory}', '--assetsDir', '${assets_root}', '--assetIndex', '${assets_index_name}', '--uuid', '${auth_uuid}'],
      jvm: ['-Djava.library.path=${natives_directory}', '-Dminecraft.launcher.brand=${launcher_name}', '-cp', '${classpath}'],
    },
  };
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(json, null, 2));
  const modsDir = path.join(dir, 'mods');
  fs.mkdirSync(modsDir, { recursive: true });
  for (let i = 0; i < options.mods; i++) {
    fs.writeFileSync(path.join(modsDir, `demo-mod-${String(i).padStart(3, '0')}.jar`), Buffer.alloc(1024 + ((i * 97) % 4096), i % 251));
  }
}

writeVersion('1.21.1-fabric', {
  mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
  java: 21,
  releaseTime: '2024-08-08T00:00:00+00:00',
  mods: 126,
  libraries: [
    { name: 'net.fabricmc:fabric-loader:0.16.5', url: 'https://maven.fabricmc.net/' },
    { name: 'com.mojang:brigadier:1.3.10', downloads: { artifact: { path: 'com/mojang/brigadier/1.3.10/brigadier-1.3.10.jar', url: 'https://libraries.minecraft.net/com/mojang/brigadier/1.3.10/brigadier-1.3.10.jar' } } },
  ],
});

writeVersion('1.20.1-forge', {
  mainClass: 'cpw.mods.bootstraplauncher.BootstrapLauncher',
  java: 17,
  releaseTime: '2023-06-12T00:00:00+00:00',
  mods: 214,
  libraries: [
    { name: 'net.minecraftforge:forge:1.20.1-47.2.0' },
    { name: 'net.minecraftforge:fmlloader:1.20.1-47.2.0' },
  ],
});

writeVersion('1.21.1', {
  mainClass: 'net.minecraft.client.main.Main',
  java: 21,
  releaseTime: '2024-08-08T00:00:00+00:00',
  mods: 0,
  libraries: [],
});

fs.writeFileSync(
  path.join(dataDir, 'settings.json'),
  `${JSON.stringify(
    {
      version: 1,
      gameDir,
      lastUsername: 'Steve',
      defaults: { allocation: 'aggressive', gc: 'auto', pretouch: true, stringDedup: true, cds: { mode: 'auto' } },
      profiles: {
        '1.21.1-fabric': {
          allocation: 'aggressive',
          gc: 'auto',
          cds: { mode: 'auto' },
          label: 'Fabric 大整合包',
          extraJvmArgs: ['-Dqcl.demo=true'],
        },
        '1.20.1-forge': {
          allocation: 'aggressive',
          gc: 'auto',
          packProfile: 'insane',
          label: 'Forge 超大型整合包',
        },
      },
    },
    null,
    2,
  )}\n`,
);

console.log(`demo data ready:\n  gameDir=${gameDir}\n  dataDir=${dataDir}`);
