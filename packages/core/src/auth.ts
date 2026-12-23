import crypto from 'node:crypto';
import type { AuthProfile } from './types';
import { LauncherError } from './types';
import { MINECRAFT_OFFLINE_UUID_DIGEST } from './hash';

/**
 * 离线模式 UUID：与 Java 的 UUID.nameUUIDFromBytes("OfflinePlayer:" + name) 一致。
 * 规范强制为 MD5（UUID v3），见 hash.ts 中的协议摘要说明；这里不是安全用途。
 */
export function offlineUuid(username: string): string {
  const digest = crypto.createHash(MINECRAFT_OFFLINE_UUID_DIGEST).update(`OfflinePlayer:${username}`, 'utf8').digest();
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x30;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = digest.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function validateUsername(username: string): string {
  const name = username.trim();
  if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) {
    throw new LauncherError('用户名必须为 1-16 位字母、数字或下划线', 'AUTH_BAD_USERNAME');
  }
  return name;
}

export function offlineAuth(username: string): AuthProfile {
  const name = validateUsername(username);
  return { username: name, uuid: offlineUuid(name), accessToken: '0', userType: 'legacy' };
}
