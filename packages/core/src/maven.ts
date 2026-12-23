import { LauncherError } from './types';

export interface MavenCoordinate {
  group: string;
  artifact: string;
  version: string;
  classifier?: string;
  extension: string;
  /** group:artifact:version[:classifier][@ext] */
  raw: string;
}

/** 解析 Maven 坐标：group:artifact:version[:classifier][@extension] */
export function parseMavenCoordinate(raw: string): MavenCoordinate {
  let extension = 'jar';
  let body = raw;
  const at = body.lastIndexOf('@');
  if (at > 0) {
    extension = body.slice(at + 1) || 'jar';
    body = body.slice(0, at);
  }
  const parts = body.split(':');
  if (parts.length < 3 || parts.some((p, i) => p.length === 0 && i < 3)) {
    throw new LauncherError(`无法解析 Maven 坐标: "${raw}"`, 'MAVEN_BAD_COORDINATE');
  }
  const [group, artifact, version, ...rest] = parts;
  if (group === undefined || artifact === undefined || version === undefined) {
    throw new LauncherError(`无法解析 Maven 坐标: "${raw}"`, 'MAVEN_BAD_COORDINATE');
  }
  const classifier = rest.length > 0 ? rest.join(':') : undefined;
  return { group, artifact, version, classifier, extension, raw };
}

/** 坐标 -> Maven 仓库内相对路径 */
export function mavenPath(coord: MavenCoordinate | string): string {
  const c = typeof coord === 'string' ? parseMavenCoordinate(coord) : coord;
  const groupPath = c.group.replace(/\./g, '/');
  const fileName = `${c.artifact}-${c.version}${c.classifier ? `-${c.classifier}` : ''}.${c.extension}`;
  return `${groupPath}/${c.artifact}/${c.version}/${fileName}`;
}

/** 在仓库基址上拼出完整 URL */
export function mavenUrl(baseUrl: string, coord: MavenCoordinate | string): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return new URL(mavenPath(coord), base).toString();
}

export const DEFAULT_MINECRAFT_LIBRARIES = 'https://libraries.minecraft.net/';
export const DEFAULT_MAVEN_CENTRAL = 'https://repo1.maven.org/maven2/';
