import { deriveCapabilities, type JavaCapabilities, type JavaInfo, type SystemProbe } from '@qcl/tuning';

export function makeProbe(over: Partial<SystemProbe> = {}): SystemProbe {
  return {
    platform: 'win32',
    os: 'windows',
    osVersion: '10.0.22631',
    arch: 'x64',
    is64Bit: true,
    cpuModel: 'Test CPU',
    physicalCores: 8,
    logicalCores: 16,
    totalRamMb: 32768,
    availableRamMb: 24000,
    ...over,
  };
}

export type MakeJavaInput = Partial<Omit<JavaInfo, 'capabilities'>> & { capabilities?: Partial<JavaCapabilities> };

export function makeJava(over: MakeJavaInput = {}): JavaInfo {
  const { capabilities: capOver, ...rest } = over;
  const major = rest.major ?? 21;
  const is64Bit = rest.is64Bit ?? true;
  const shen = major >= 15 && major < 23;
  const caps = deriveCapabilities(major, is64Bit, shen);
  if (capOver) Object.assign(caps, capOver);
  return {
    path: 'C:/jdk/bin/java.exe',
    fullVersion: `${major}.0.1`,
    vendor: 'Test',
    arch: 'x64',
    ...rest,
    major,
    is64Bit,
    capabilities: caps,
  };
}
