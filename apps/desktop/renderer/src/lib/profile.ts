import type { AllocationMode, CdsMode, CpuPriority, GcKind, HugePagesMode, LaunchProfile, PackClass } from '@qcl/tuning';

export interface Draft {
  allocation: AllocationMode;
  gc: GcKind | 'auto';
  memoryMode: 'auto' | 'manual';
  maxMb: string;
  minMb: string;
  pretouch: boolean;
  stringDedup: boolean;
  cdsMode: CdsMode;
  hugePages: HugePagesMode;
  cpuAffinity: string;
  cpuPriority: CpuPriority;
  compileScaling: string;
  directMemoryMb: string;
  codeCacheMb: string;
  extraJvmArgs: string;
  width: string;
  height: string;
  fullscreen: boolean;
  extraGameArgs: string;
  javaPath: string;
  packProfile: PackClass | '';
  modCount: string;
  label: string;
}

export function emptyDraft(): Draft {
  return {
    allocation: 'aggressive',
    gc: 'auto',
    memoryMode: 'auto',
    maxMb: '',
    minMb: '',
    pretouch: true,
    stringDedup: true,
    cdsMode: 'auto',
    hugePages: 'off',
    cpuAffinity: '',
    cpuPriority: 'normal',
    compileScaling: '',
    directMemoryMb: '',
    codeCacheMb: '',
    extraJvmArgs: '',
    width: '',
    height: '',
    fullscreen: false,
    extraGameArgs: '',
    javaPath: '',
    packProfile: '',
    modCount: '',
    label: '',
  };
}

export function profileToDraft(profile?: LaunchProfile): Draft {
  const draft = emptyDraft();
  if (!profile) return draft;
  draft.allocation = profile.allocation ?? draft.allocation;
  draft.gc = profile.gc ?? draft.gc;
  draft.memoryMode = profile.memory?.mode ?? draft.memoryMode;
  draft.maxMb = profile.memory?.maxMb !== undefined ? String(profile.memory.maxMb) : '';
  draft.minMb = profile.memory?.minMb !== undefined ? String(profile.memory.minMb) : '';
  draft.pretouch = profile.pretouch ?? draft.pretouch;
  draft.stringDedup = profile.stringDedup ?? draft.stringDedup;
  draft.cdsMode = profile.cds?.mode ?? draft.cdsMode;
  draft.hugePages = profile.hugePages ?? draft.hugePages;
  draft.cpuAffinity = profile.cpu?.affinity ?? '';
  draft.cpuPriority = profile.cpu?.priority ?? draft.cpuPriority;
  draft.compileScaling = profile.jit?.compileThresholdScaling !== undefined ? String(profile.jit.compileThresholdScaling) : '';
  draft.directMemoryMb = typeof profile.directMemoryMb === 'number' ? String(profile.directMemoryMb) : '';
  draft.codeCacheMb = typeof profile.codeCacheMb === 'number' ? String(profile.codeCacheMb) : '';
  draft.extraJvmArgs = (profile.extraJvmArgs ?? []).join('\n');
  draft.width = profile.game?.width !== undefined ? String(profile.game.width) : '';
  draft.height = profile.game?.height !== undefined ? String(profile.game.height) : '';
  draft.fullscreen = profile.game?.fullscreen ?? draft.fullscreen;
  draft.extraGameArgs = (profile.game?.extraArgs ?? []).join('\n');
  draft.javaPath = profile.javaPath ?? '';
  draft.packProfile = profile.packProfile ?? '';
  draft.modCount = profile.modCount !== undefined ? String(profile.modCount) : '';
  draft.label = profile.label ?? '';
  return draft;
}

function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function numberOrUndefined(text: string): number | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

export function draftToProfile(draft: Draft): LaunchProfile {
  const profile: LaunchProfile = {
    allocation: draft.allocation,
    gc: draft.gc,
    pretouch: draft.pretouch,
    stringDedup: draft.stringDedup,
    hugePages: draft.hugePages,
    cds: { mode: draft.cdsMode },
    extraJvmArgs: splitLines(draft.extraJvmArgs),
    game: {
      fullscreen: draft.fullscreen,
      extraArgs: splitLines(draft.extraGameArgs),
    },
  };
  if (draft.label.trim()) profile.label = draft.label.trim();
  if (draft.memoryMode === 'manual') {
    const maxMb = numberOrUndefined(draft.maxMb);
    const minMb = numberOrUndefined(draft.minMb);
    profile.memory = {
      mode: 'manual',
      ...(maxMb !== undefined ? { maxMb } : {}),
      ...(minMb !== undefined ? { minMb } : {}),
    };
  } else {
    profile.memory = { mode: 'auto' };
  }
  profile.cpu = {
    ...(draft.cpuAffinity.trim() ? { affinity: draft.cpuAffinity.trim() } : {}),
    priority: draft.cpuPriority,
  };
  const compile = numberOrUndefined(draft.compileScaling);
  if (compile !== undefined) profile.jit = { compileThresholdScaling: compile };
  const direct = numberOrUndefined(draft.directMemoryMb);
  if (direct !== undefined) profile.directMemoryMb = direct;
  const codeCache = numberOrUndefined(draft.codeCacheMb);
  if (codeCache !== undefined) profile.codeCacheMb = codeCache;
  const width = numberOrUndefined(draft.width);
  const height = numberOrUndefined(draft.height);
  if (width !== undefined && height !== undefined) profile.game = { ...profile.game, width, height };
  if (draft.javaPath.trim()) profile.javaPath = draft.javaPath.trim();
  if (draft.packProfile) profile.packProfile = draft.packProfile;
  const modCount = numberOrUndefined(draft.modCount);
  if (modCount !== undefined) profile.modCount = modCount;
  return profile;
}
