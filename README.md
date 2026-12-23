# QCL

QCL 是一个面向大型 Minecraft 整合包的桌面启动器。它按当前可用内存和实例规模计算堆、选择 GC，并允许为每个版本单独覆盖 JVM 与游戏参数。

支持 Windows、Linux、macOS。

## 功能

- **实例**：扫描 `versions/`，解析原版、Fabric、Quilt、Forge、NeoForge 与 `inheritsFrom` 继承链。
- **启动配置**：每个实例独立保存分配策略、堆、GC、JIT、CDS、大页、CPU 亲和性、进程优先级、Java 路径和游戏参数。
- **启动预演**：启动前展示堆、GC、非堆预算、警告和完整命令行，不直接执行游戏。
- **资源下载**：从 Modrinth 搜索 Mod、资源包和光影，按实例的 Minecraft 版本与加载器筛选，解析必需依赖。
- **原版安装**：通过 Mojang manifest 下载版本 JSON、client、libraries、natives 和资源文件。
- **界面**：Svelte 5，自动/浅色/深色主题；背景支持自定义图片、Minecraft 截图与自动保存的退出前画面；界面透明度可设为 0%，文字和边框始终保持不透明；无边框透明窗口配有可拖拽标题栏与最小化、最大化、关闭按钮。
- **离线启动**：离线 UUID 与 Java `UUID.nameUUIDFromBytes` 一致。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面外壳 | Electron 38 |
| 渲染层 | Svelte 5 + Vite 8 + TypeScript |
| 启动内核 | TypeScript / Node.js 22 |
| 打包 | electron-builder（NSIS / portable / MSIX / AppImage / tar.gz / deb / dmg / zip） |

生产渲染包约 105 KB JavaScript、29 KB CSS。

## 快速开始

要求 Node.js 22+、npm，以及至少一个 JDK（17 或 21）。

```bash
npm install
npm run desktop
```

其他命令：

```bash
npm run typecheck      # tsc + svelte-check
npm test               # 单元、集成与真实 Java 进程测试
npm run desktop:smoke  # 启动冒烟测试
npm run demo:data      # 生成演示实例
npm run ui:check       # 需先运行 desktop:devtools
```

## 打包

```bash
npm run dist:win       # Windows x64：NSIS 安装包、便携 exe、MSIX
npm run dist:linux     # Linux x64：AppImage、tar.gz 便携包、deb 安装包
npm run dist:mac       # macOS：dmg 安装包、zip 便携包
```

产物写入 `release/`：

| 平台 | 便携版 | 安装版 |
| --- | --- | --- |
| Windows x64 | `QCL Portable 2.0.0.exe` | `QCL Setup 2.0.0.exe`、`QCL-2.0.0-x64.msix` |
| Linux x64 | `QCL-2.0.0-x86_64.AppImage`、`QCL-2.0.0-x64.tar.gz` | `qcl_2.0.0_amd64.deb` |
| macOS | `zip` 便携包 | `dmg` 安装包 |

`.github/workflows/build.yml` 提供 Windows、Linux、macOS 三平台构建矩阵，打标签或手动触发即可产出安装包。Linux 与 macOS 安装包需在对应系统或 CI 构建；Windows 不能交叉生成 AppImage 与 dmg。

macOS 安装包未签名；发布前需要配置 Apple Developer ID 与公证。Linux 包未签名。

## Windows 自签名

`scripts/package-win.ps1` 会自动生成本地自签名证书并通过 `CSC_LINK` / `CSC_KEY_PASSWORD` 交给 electron-builder，对 NSIS 安装包、便携 exe、MSIX、`qcl.exe` 与卸载器签名。证书、PFX 与自动生成的密码文件位于 `apps/desktop/build/`，均已被 `.gitignore` 排除，且仓库不保存任何固定密码。如需指定密码，可在运行前设置环境变量 `QCL_SIGN_PFX_PASSWORD`；否则脚本会在首次生成证书时随机生成密码并写入本地被忽略的密码文件。

```powershell
npm run dist:win                     # 生成证书并签名构建
pwsh -File scripts/package-win.ps1 -Trust   # 同时把证书导入当前用户信任库
```

说明：

- 自签名证书只用于本机/内部构建，不等于受公共 CA 或 SmartScreen 信任的正式发布签名。
- MSIX 侧载安装要求把证书加入本地计算机的受信任根/受信任人存储，通常需要管理员权限；仅当前用户信任不足以让 `Add-AppxPackage` 接受 MSIX。
- 证书换到其他电脑前，需要先导入信任或使用其他正式签名。
- 安装 MSIX 时可在管理员 PowerShell 中导入 `apps/desktop/build/qcl-self-signed.cer` 到 `Cert:\LocalMachine\Root` 与 `Cert:\LocalMachine\TrustedPeople`，再执行 `Add-AppxPackage release\QCL-2.0.0-x64.msix`。

## 外观与透明度

- 背景来源：自定义图片、`.minecraft/screenshots`、`versions/<id>/screenshots`，以及 QCL 在游戏运行时每隔 15 秒保存的最后画面。游戏退出前会再尝试捕获一帧，写入 `data/captures/last-game.png`。
- 选中图片或截图后会复制到 QCL 数据目录，原文件移动或删除后背景仍可用。
- **图片透明度**只影响背景图片。
- **界面透明度**只影响应用背景、面板与输入框；文字颜色与主要边框保持不透明。0% 时面板背景完全透明，文字和边框仍可阅读。
- 不使用毛玻璃或背景模糊效果。窗口本身使用透明 BrowserWindow；当图片透明度与界面透明度都为 0% 时，只保留文字和边框，可以直接看到桌面。设置 `hasShadow: false` 以避免透明窗口的残影问题。
- 透明窗口在 Windows 上不会显示系统标题栏，因此界面自带 38px 标题栏：可拖拽移动窗口、双击最大化，右侧提供最小化、最大化/还原、关闭按钮，窗口外围保留 1px 实色边框。

## 免责声明

本项目是独立的第三方开源启动器，与 Mojang Studios、Microsoft、Modrinth、CurseForge 及其关联方没有任何官方关联、赞助或背书关系。Minecraft 是 Mojang Studios 的商标。使用本项目下载、安装或运行游戏及第三方资源时，请遵守对应平台的服务条款与许可协议；项目不提供游戏本体或任何受版权保护的资源。

本项目按“现状”提供，不附带任何明示或暗示的担保。使用本软件所产生的风险由使用者自行承担，包括但不限于账号、存档与数据丢失、系统配置变更、第三方资源安全以及自签名安装包的信任风险。完整声明见 [DISCLAIMER.md](DISCLAIMER.md)。

## 平台说明

| 平台 | 状态 |
| --- | --- |
| Windows | 已产出便携 exe、NSIS 安装包、MSIX；均已自签名 |
| Linux | 已产出 AppImage、tar.gz 便携包、deb 安装包；CI 在 Ubuntu 验证 |
| macOS | CI 产出 dmg 安装包与 zip 便携包；需签名与公证 |
| iOS / Android | 不支持本地启动 Java 版 Minecraft |

Electron 不能构建 iOS 或 Android 应用。Java 版 Minecraft 依赖桌面 JVM、文件系统与图形栈，移动端需要独立的 Java 运行时和启动栈，不能复用当前 Node/Electron 内核。移动端如要做，合理方向是远程控制桌面实例的伴随应用，而不是本地启动器。

## 项目结构

```text
apps/
  desktop/        Electron 主进程、preload、Svelte 渲染层与打包配置
  cli/            命令行入口
packages/
  core/           版本解析、下载、natives、参数构建、进程启动
  tuning/         内存、GC、JVM flags、系统探测
  pack/           整合包分析与 mod 扫描
  market/         Modrinth 客户端
  service/        服务层，供 Electron 与 CLI 共用
scripts/          构建、演示数据、UI 检查
tests/e2e/        真实 JVM 参数与进程测试
```

## 验证

```bash
npm test
npm run typecheck
npm run desktop:smoke
```

当前结果：

- 86 项测试通过，包含真实 Java 进程、离线 UUID、下载校验、Modrinth 解析与资源安装。
- `svelte-check` 0 errors。
- UI 检查覆盖窗口标题栏与最小化/最大化/还原控制、启动预演、三种主题、Modrinth 搜索与安装、设置页、自定义背景、游戏截图选择、图片/界面透明度，以及 0% 时文字与边框仍不透明。
- Windows 的 NSIS 安装包、便携 exe、MSIX、`qcl.exe` 与卸载器均已使用自签名证书签名，本机信任证书后签名状态为 Valid。
- Linux 已构建 AppImage、tar.gz 便携包与 deb 安装包；Windows 本机不能运行，交由 CI 或 Linux 环境验证运行时。
- macOS 需在 macOS 或 CI 构建与验证。

## 限制

- 仅使用离线用户名；Microsoft OAuth 未接入。
- 资源市场仅支持 Modrinth；CurseForge 需要 API key。
- 不自动安装 Fabric/Forge/NeoForge 加载器，需要版本 JSON 已存在。
- 不支持 `.mrpack` 一键创建实例；可分析整合包并给出配置建议。
- 移动端不提供本地 Java 版启动能力，原因见上文。
