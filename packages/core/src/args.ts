import type { ArgumentEntry, AuthProfile, RuleContext, VersionJson } from './types';
import { LauncherError } from './types';
import { defaultRuleContext, evaluateRules } from './rules';

export type PlaceholderMap = Record<string, string>;

export interface ArgumentContext {
  version: VersionJson;
  gameDir: string;
  assetsDir: string;
  nativesDir: string;
  /** 已解析好的 classpath（绝对路径，不含 client jar 的也由调用者自行补齐） */
  classpath: string[];
  libraryDirectory: string;
  auth: AuthProfile;
  versionName?: string;
  versionType?: string;
  resolution?: { width: number; height: number };
  demo?: boolean;
  features?: Record<string, boolean>;
  userProperties?: string;
  launcherName?: string;
  launcherVersion?: string;
  log4jConfigPath?: string;
  primaryJar?: string;
  ruleContext?: RuleContext;
}

export function buildRuleContext(ctx: ArgumentContext): RuleContext {
  const base = ctx.ruleContext ?? defaultRuleContext();
  const features: Record<string, boolean> = {
    is_demo_user: ctx.demo ?? false,
    has_custom_resolution: !!ctx.resolution,
    has_quick_plays_support: false,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: false,
    is_quick_play_realms: false,
    ...(ctx.features ?? {}),
  };
  return { ...base, features };
}

export function buildPlaceholderMap(ctx: ArgumentContext, ruleCtx: RuleContext): PlaceholderMap {
  const sep = process.platform === 'win32' ? ';' : ':';
  const indexName = ctx.version.assetIndex?.id ?? ctx.version.assets ?? 'legacy';
  return {
    auth_player_name: ctx.auth.username,
    auth_uuid: ctx.auth.uuid,
    auth_access_token: ctx.auth.accessToken,
    auth_session: `token:${ctx.auth.accessToken}:${ctx.auth.uuid}`,
    user_type: ctx.auth.userType,
    user_properties: ctx.userProperties ?? '{}',
    version_name: ctx.versionName ?? ctx.version.id,
    version_type: ctx.versionType ?? ctx.version.type ?? 'release',
    game_directory: ctx.gameDir,
    assets_root: ctx.assetsDir,
    game_assets: ctx.assetsDir,
    assets_index_name: indexName,
    natives_directory: ctx.nativesDir,
    classpath: ctx.classpath.join(sep),
    classpath_separator: sep,
    library_directory: ctx.libraryDirectory,
    launcher_name: ctx.launcherName ?? 'QCL',
    launcher_version: ctx.launcherVersion ?? '1.0.0',
    resolution_width: ctx.resolution ? String(ctx.resolution.width) : '',
    resolution_height: ctx.resolution ? String(ctx.resolution.height) : '',
    primary_jar: ctx.primaryJar ?? '',
    // 快速进入相关的占位符在功能未启用时由规则短路，不会出现在最终参数里
    quickPlayPath: '',
    quickPlaySingleplayer: '',
    quickPlayMultiplayer: '',
    quickPlayRealms: '',
    // 规则上下文里用于 rule 匹配的 os 信息在某些 JSON 占位符中可能出现
    os: ruleCtx.os,
  };
}

const PLACEHOLDER_RE = /\$\{([A-Za-z0-9_]+)\}/g;

export function substitutePlaceholders(token: string, map: PlaceholderMap): string {
  return token.replace(PLACEHOLDER_RE, (_whole, key: string) => {
    if (!(key in map)) {
      throw new LauncherError(`未知的参数占位符: \${${key}}`, 'ARG_UNKNOWN_PLACEHOLDER');
    }
    return map[key]!;
  });
}

/** 检查字符串里是否还残留任何 \${...}（校验输出） */
export function findPlaceholders(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(PLACEHOLDER_RE)) found.push(m[1]!);
  return found;
}

function expandEntries(entries: ArgumentEntry[] | undefined, ruleCtx: RuleContext, map: PlaceholderMap): string[] {
  const out: string[] = [];
  for (const entry of entries ?? []) {
    if (typeof entry === 'string') {
      out.push(substitutePlaceholders(entry, map));
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    if (!evaluateRules(entry.rules, ruleCtx)) continue;
    const values = Array.isArray(entry.value) ? entry.value : [entry.value];
    for (const v of values) {
      if (typeof v === 'string') out.push(substitutePlaceholders(v, map));
    }
  }
  return out;
}

/** 把 legacy minecraftArguments 模板按空白切成 token（支持双引号包裹） */
export function tokenizeLegacyArguments(template: string): string[] {
  const tokens: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (const m of template.matchAll(re)) {
    if (m[1] !== undefined) tokens.push(m[1].replace(/\\(.)/g, '$1'));
    else if (m[2] !== undefined) tokens.push(m[2]);
  }
  return tokens;
}

export interface BuiltArguments {
  jvmArgs: string[];
  gameArgs: string[];
  ruleContext: RuleContext;
  placeholders: PlaceholderMap;
}

/**
 * 生成版本 JSON 自带的 JVM 参数与游戏参数（不含调优器的 JVM 参数）。
 * - 现代格式（arguments.game/jvm）：按 rules 过滤后逐项替换占位符
 * - 旧格式（minecraftArguments）：先分词再逐 token 替换（避免用户名等把空格注入成额外参数）
 * - 追加 log4j 配置 JVM 参数（若提供配置文件路径）
 */
export function buildArguments(ctx: ArgumentContext): BuiltArguments {
  const ruleCtx = buildRuleContext(ctx);
  const placeholders = buildPlaceholderMap(ctx, ruleCtx);
  let jvmArgs = expandEntries(ctx.version.arguments?.jvm, ruleCtx, placeholders);
  let gameArgs = expandEntries(ctx.version.arguments?.game, ruleCtx, placeholders);

  if ((ctx.version.arguments?.game === undefined || ctx.version.arguments?.game.length === 0) && ctx.version.minecraftArguments) {
    gameArgs = tokenizeLegacyArguments(ctx.version.minecraftArguments).map((t) => substitutePlaceholders(t, placeholders));
  }

  const log4j = ctx.version.logging?.client;
  if (log4j?.argument) {
    if (ctx.log4jConfigPath) {
      jvmArgs.push(substitutePlaceholders(log4j.argument.replace('${path}', ctx.log4jConfigPath), placeholders));
    } else {
      // 没有配置文件时跳过 log4j 参数，避免 JVM 读取不存在的文件而报错
      // 调用方可通过 warnings 得知；这里静默跳过保持行为稳定
    }
  }

  return { jvmArgs, gameArgs, ruleContext: ruleCtx, placeholders };
}
