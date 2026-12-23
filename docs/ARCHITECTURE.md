# QCL 架构与启动管线

## 模块职责

### `packages/core` — 与 Minecraft 协议/文件格式打交道

| 文件 | 职责 |
| --- | --- |
| `types.ts` | 版本 JSON、规则、参数、库、认证、错误类型 |
| `rules.ts` | Mojang rule 求值（os/version/arch/features）、Darwin→macOS 版本换算 |
| `version.ts` | `inheritsFrom` 链加载/合并、库去重、client jar 归属（`jar` 字段） |
| `maven.ts` | 坐标解析、仓库路径与 URL |
| `library.ts` | 规则过滤、artifact 解析、旧/新 natives 格式、classpath 顺序 |
| `natives.ts` | 安全解压（META-INF 过滤、zip-slip 防护、clean 语义） |
| `args.ts` | 占位符、feature/OS 条件参数、legacy minecraftArguments 分词 |
| `downloader.ts` | 并发池、`.part` + Range 续传、SHA-1/大小校验、原子 rename |
| `installer.ts` | manifest→版本链→库→client→资源→legacy virtual 资源 |
| `launch.ts` | 冲突参数剥离、最终参数顺序、脱敏、spawn、CDS 目录修复 |
| `auth.ts` | 离线 UUID（UUID v3，与 Java 逐位一致） |

### `packages/tuning` — 纯函数调优内核

`probeSystem` → `discoverRuntimes` / `detectJava` → `chooseRuntime` →
`planMemory` → `selectGc` → `buildTuningFlags` → `planTuning`。

- `model.ts`：档案类型、深合并、默认值、容错 JSON 解析
- `system.ts`：总/可用内存、逻辑/物理核心、平台与版本
- `java.ts`：`java -version` 解析、release 文件、Shenandoah 真实探测、能力矩阵
- `runtime.ts`：三端常见 JDK 目录扫描、路径去重、按版本选 Java
- `memory.ts`：分配公式与所有钳制/警告
- `gc.ts`：自动/手动 GC 策略及回退
- `flags.ts`：按能力生成 flag，并给每条 flag 附 rationale
- `cpu.ts`：亲和性表达式解析、taskset 前缀、Windows 进程级调优
- `planner.ts`：组合、CDS 路径、快捷预设

### `packages/service` — 无 UI 的应用服务

被 CLI 与 Electron 共用，保证启动、实例与调优逻辑只有一份实现；
服务层还封装 Modrinth 搜索/版本/安装、必需依赖解析与官方版本清单。

主要方法：`listInstances`、`previewLaunch`、`launch`、`stop`、`install`、`saveVersionProfile`、
`resetVersionProfile`、`setGameDir`、`searchMarket`、`marketProject`、`marketVersions`、`installResource`、`listMinecraftVersions`、`analyzePackFile`。
通过 `EventEmitter` 发 `log` / `exit` / `install-progress` / `instances-changed`。

### `packages/market` — Modrinth 客户端

公开读 API：搜索 facets（project_type / game versions / loader）、项目、版本、批量项目。
带 User-Agent、超时、5 分钟内存缓存与容错解析；服务层在此之上实现落盘与依赖递归。

### `apps/desktop` — 胖客户端外壳

- 主进程：窗口、菜单、IPC 校验、对话框、事件转发、smoke 模式。
- preload：`contextBridge` 暴露白名单 `window.qcl` API；`sandbox: true`。
- 渲染层：**Svelte 5（runes）+ Vite 8**，无 Node 访问；主题由 `html[data-theme]` 驱动。
- 页面职责：首页只负责启动与最近实例；实例页负责配置、预演、日志与版本安装；资源页只负责 Modrinth 搜索与安装；设置页负责外观、目录与 Java。
- 外观：主题、背景图片、图片透明度与界面透明度保存在渲染层 localStorage；背景图片、游戏截图与退出前画面由主进程复制到数据目录。界面透明度只作用于背景与面板，文字和边框保持不透明。窗口使用透明无边框 BrowserWindow，由渲染层标题栏提供拖拽区、窗口边框与最小化/最大化/关闭控制。
- 打包：`apps/desktop/package.json` 的 `build` 字段配置 electron-builder；Windows 产出 NSIS、portable 与 MSIX，Linux 产出 AppImage、tar.gz 与 deb，macOS 产出 dmg 与 zip。

## 启动序列

1. `service.prepare(versionId, username)`
   - `loadVersion` 合并继承链
   - `detectLoaderFromVersion` + `scanModsDir` 得到加载器/mod 数
   - 合并全局默认与版本档案 → `ResolvedProfile`
   - 按版本 `javaVersion.majorVersion` 匹配 Java（可覆盖）
   - `planTuning`：内存 → GC → flags，生成 rationale/warnings
   - 解析库、classpath、client jar、log4j 配置、资源目录
   - `buildArguments` + `assembleLaunchArgs`（剥离冲突参数）
2. `service.launch`
   - 创建 game/assets 目录，解压 natives（清空旧内容）
   - Linux 亲和性转成 `taskset` 前缀；Windows 启动后异步设置亲和性/优先级
   - 同步创建日志文件 → spawn → 事件流 → 退出事件
3. UI 仅消费事件与预览结果，不参与任何 JVM 决策。

资源安装管线：`searchMarket` → `marketVersions` → `installResource` → 选择 primary 文件 →
SHA-1 校验下载 → 解析 required 依赖并递归（深度 ≤2、文件 ≤14）→ 报告 warnings。

## 关键设计决策

- **调优器只输出数据，不启动进程**：`planTuning` 是纯函数，测试不需要 Java。
- **能力探测优先于版本号推断**：Shenandoah、ZGC、AutoCDS 都按真实运行时判定。
- **安全边界显式化**：每个越界钳制都有对应 warning；手动模式不偷偷改数。
- **参数有据可查**：flag 与 rationale 一一对应，预演面板可展开查看。
- **CDS 目录必须预创建**：JVM 不会创建父目录，JDK 25 会因此在退出阶段崩溃。
- **版本 JSON 冲突参数必须剥离**：否则后出现的 `-Xmx` 或另一个 GC 选择会覆盖/冲突。
- **测试走真实 Java**：夹具是一个会打印实际 `maxMemory`、输入参数与离线 UUID 的类，
  完整走参数构建 → spawn → 断言，而不是只比较字符串。
