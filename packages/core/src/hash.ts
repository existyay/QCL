import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';

/**
 * Minecraft 协议固定使用的摘要算法（仅用于与 Mojang 官方清单/资源哈希对照，不是安全边界）：
 * - SHA-1：官方 version manifest、资源索引与 libraries 的校验字段全是 SHA-1，无法替换为 SHA-256。
 * - 离线 UUID 的 MD5 同样来自 Java UUID.nameUUIDFromBytes 规范。
 * 写成常量以避免各处散落硬编码，同时明确这是协议要求而非可自由选择的安全摘要。
 */
export const MOJANG_PROTOCOL_DIGEST = 'sha1' as const;
export const MINECRAFT_OFFLINE_UUID_DIGEST = 'md5' as const;

export function sha1Hex(data: string | Uint8Array): string {
  return crypto.createHash(MOJANG_PROTOCOL_DIGEST).update(data).digest('hex');
}

export async function sha1File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash(MOJANG_PROTOCOL_DIGEST);
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function fileSize(p: string): Promise<number | undefined> {
  try {
    const stat = await fs.stat(p);
    return stat.size;
  } catch {
    return undefined;
  }
}
