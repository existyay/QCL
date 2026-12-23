import type { Rule, RuleContext, OsName } from './types';

export function currentOs(): OsName {
  switch (process.platform) {
    case 'win32':
      return 'windows';
    case 'darwin':
      return 'osx';
    default:
      return 'linux';
  }
}

/**
 * 把 Node 的 os.release() 口径转换成 Mojang rule 的 os.version 口径。
 * - Windows: 10.0.22631 直接匹配 `^10\.`
 * - macOS: Darwin 23.x -> macOS 14.0（旧版本 JSON 里有 `^10\.` 这类规则，必须换算）
 * - Linux: 原样（极少有 version 规则）
 */
export function normalizeOsVersion(platform: NodeJS.Platform, release: string): string {
  if (platform === 'darwin') {
    const major = Number.parseInt(release.split('.')[0] ?? '', 10);
    if (Number.isFinite(major)) {
      if (major >= 20) return `${major - 9}.0`;
      if (major >= 5) return `10.${major - 4}`;
    }
    return release;
  }
  return release || '0.0';
}

/**
 * 评估 Mojang rule 列表。
 * 规则语义：无规则 => 允许；否则按顺序评估，命中的最后一条决定结果，初始为拒绝。
 * 一条 rule 命中 = os 约束全部满足 且 features 约束全部满足。
 */
export function evaluateRules(rules: Rule[] | undefined, ctx: RuleContext): boolean {
  if (!rules || rules.length === 0) return true;
  let allowed = false;
  for (const rule of rules) {
    if (ruleMatches(rule, ctx)) allowed = rule.action === 'allow';
  }
  return allowed;
}

export function ruleMatches(rule: Rule, ctx: RuleContext): boolean {
  if (rule.os) {
    const os = rule.os;
    if (os.name && os.name !== ctx.os) return false;
    if (os.version) {
      let re: RegExp;
      try {
        re = new RegExp(os.version);
      } catch {
        return false;
      }
      if (!re.test(ctx.osVersion)) return false;
    }
    if (os.arch) {
      // Mojang 的 arch 词表：x86 = 32 位 x86；x86_64/x64 = 64 位；arm64；arm
      const wanted = normalizeRuleArch(os.arch);
      if (wanted !== normalizeRuleArch(ctx.arch)) return false;
    }
  }
  if (rule.features) {
    for (const [key, expected] of Object.entries(rule.features)) {
      const actual = ctx.features[key] ?? false;
      if (actual !== expected) return false;
    }
  }
  return true;
}

export function normalizeRuleArch(arch: string): string {
  switch (arch.toLowerCase()) {
    case 'x86':
    case 'x86_32':
    case 'ia32':
      return 'ia32';
    case 'x64':
    case 'x86_64':
    case 'amd64':
      return 'x64';
    case 'arm64':
    case 'aarch64':
      return 'arm64';
    case 'arm':
    case 'arm32':
      return 'arm';
    default:
      return arch.toLowerCase();
  }
}

/** 为最常见的启动场景构造 RuleContext。 */
export function defaultRuleContext(overrides: Partial<RuleContext> = {}): RuleContext {
  return {
    os: currentOs(),
    osVersion: normalizeOsVersion(process.platform, safeOsRelease()),
    arch: process.arch,
    features: {},
    ...overrides,
  };
}

import os from 'node:os';
function safeOsRelease(): string {
  try {
    return os.release();
  } catch {
    return '';
  }
}
