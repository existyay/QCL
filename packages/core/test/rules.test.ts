import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultRuleContext,
  evaluateRules,
  normalizeOsVersion,
  normalizeRuleArch,
  ruleMatches,
  type RuleContext,
} from '@qcl/core';

const winCtx: RuleContext = { os: 'windows', osVersion: '10.0.22631', arch: 'x64', features: {} };

test('无规则默认允许', () => {
  assert.equal(evaluateRules(undefined, winCtx), true);
  assert.equal(evaluateRules([], winCtx), true);
});

test('按顺序评估，最后一条命中的规则决定结果', () => {
  const rules = [
    { action: 'allow' as const, os: { name: 'windows' } },
    { action: 'disallow' as const, os: { name: 'windows', version: '^10\\.' } },
  ];
  assert.equal(evaluateRules(rules, winCtx), false);
  assert.equal(evaluateRules(rules, { ...winCtx, osVersion: '6.1' }), true);
  assert.equal(evaluateRules([{ action: 'allow' as const, os: { name: 'osx' } }], winCtx), false);
});

test('os.version 正则匹配 Windows 版本', () => {
  assert.equal(ruleMatches({ action: 'allow', os: { version: '^10\\.' } }, winCtx), true);
  assert.equal(ruleMatches({ action: 'allow', os: { version: '^6\\.1' } }, winCtx), false);
  // 非法正则不应让启动崩溃，直接视为不命中
  assert.equal(ruleMatches({ action: 'allow', os: { version: '([' } }, winCtx), false);
});

test('features 必须与运行时布尔值一致', () => {
  const rule = { action: 'allow' as const, features: { has_custom_resolution: true } };
  assert.equal(evaluateRules([rule], winCtx), false);
  assert.equal(evaluateRules([rule], { ...winCtx, features: { has_custom_resolution: true } }), true);
  // 运行时有该 feature 但规则期望 false -> 不命中
  assert.equal(
    evaluateRules([{ action: 'allow', features: { is_demo_user: false } }], { ...winCtx, features: { is_demo_user: true } }),
    false,
  );
});

test('os.arch 词表归一化', () => {
  assert.equal(normalizeRuleArch('x86'), 'ia32');
  assert.equal(normalizeRuleArch('x86_64'), 'x64');
  assert.equal(normalizeRuleArch('aarch64'), 'arm64');
  assert.equal(evaluateRules([{ action: 'allow', os: { arch: 'x86' } }], winCtx), false);
  assert.equal(evaluateRules([{ action: 'allow', os: { arch: 'x86' } }], { ...winCtx, arch: 'ia32' }), true);
  assert.equal(evaluateRules([{ action: 'allow', os: { arch: 'x86_64' } }], winCtx), true);
});

test('macOS 内核版本换算为 macOS 版本（兼容旧 JSON 的 ^10\\. 规则）', () => {
  assert.equal(normalizeOsVersion('darwin', '23.4.0'), '14.0');
  assert.equal(normalizeOsVersion('darwin', '20.0.0'), '11.0');
  assert.equal(normalizeOsVersion('darwin', '18.7.0'), '10.14');
  assert.equal(normalizeOsVersion('win32', '10.0.22631'), '10.0.22631');
});

test('defaultRuleContext 立即求值当前环境', () => {
  const ctx = defaultRuleContext();
  assert.ok(['windows', 'osx', 'linux'].includes(ctx.os));
  assert.ok(['x64', 'ia32', 'arm64', 'arm'].includes(ctx.arch));
  assert.equal(typeof ctx.osVersion, 'string');
});
