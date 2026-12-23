import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import type { NativeJar } from './library';
import { LauncherError } from './types';

export interface ExtractNativesOptions {
  /** 解压前是否清空 natives 目录（官方启动器行为；默认 true） */
  clean?: boolean;
  onWarn?: (message: string) => void;
}

function isExcluded(entryName: string, excludes: string[]): boolean {
  for (const ex of excludes) {
    if (!ex) continue;
    if (entryName === ex || entryName.startsWith(ex)) return true;
    // 允许 exclude 写成 "META-INF" 或 "META-INF/"
    if (!ex.endsWith('/') && entryName.startsWith(`${ex}/`)) return true;
  }
  return false;
}

/**
 * 把 natives jar 解压到目标目录：
 * - 跳过目录项、排除列表（META-INF/ 等）
 * - 防 zip-slip：解析后的路径必须仍在目标目录内
 */
export function extractNatives(nativeJars: NativeJar[], targetDir: string, options: ExtractNativesOptions = {}): number {
  const clean = options.clean ?? true;
  const resolvedTarget = path.resolve(targetDir);
  if (clean && fs.existsSync(resolvedTarget)) {
    fs.rmSync(resolvedTarget, { recursive: true, force: true });
  }
  fs.mkdirSync(resolvedTarget, { recursive: true });

  let extracted = 0;
  for (const jar of nativeJars) {
    if (!fs.existsSync(jar.path)) {
      throw new LauncherError(`找不到 natives jar: ${jar.path}`, 'NATIVE_JAR_MISSING');
    }
    let zip: AdmZip;
    try {
      zip = new AdmZip(jar.path);
    } catch (err) {
      throw new LauncherError(`无法读取 natives jar: ${jar.path}`, 'NATIVE_JAR_BAD_ZIP', err);
    }
    for (const entry of zip.getEntries()) {
      if (entry.isDirectory) continue;
      const rawName = entry.entryName.replace(/\\/g, '/');
      if (isExcluded(rawName, jar.exclude)) continue;
      if (rawName.startsWith('/') || /^[A-Za-z]:/.test(rawName)) {
        options.onWarn?.(`跳过可疑的绝对路径条目: ${jar.name}!${rawName}`);
        continue;
      }
      const dest = path.resolve(resolvedTarget, rawName);
      if (dest !== resolvedTarget && !dest.startsWith(resolvedTarget + path.sep)) {
        options.onWarn?.(`跳过越界的 zip 条目: ${jar.name}!${rawName}`);
        continue;
      }
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, entry.getData());
        extracted++;
      } catch (err) {
        throw new LauncherError(`解压 natives 文件失败: ${rawName}`, 'NATIVE_EXTRACT_FAILED', err);
      }
    }
  }
  return extracted;
}

/** 读取 zip 内的所有文件条目（用于其他场景，如整合包 overrides 检查） */
export function listZipEntries(zipPath: string): string[] {
  const zip = new AdmZip(zipPath);
  return zip.getEntries().filter((e) => !e.isDirectory).map((e) => e.entryName.replace(/\\/g, '/'));
}
