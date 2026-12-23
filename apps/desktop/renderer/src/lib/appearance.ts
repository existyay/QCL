export interface Appearance {
  background: string | null;
  /** 背景图片透明度，0 为完全透明，100 为原始亮度。 */
  backgroundOpacity: number;
  /** 界面背景与面板透明度，0 为完全透明，100 为完全不透明。文字和边框不受影响。 */
  surfaceOpacity: number;
}

const STORAGE_KEY = 'qcl.appearance';

const DEFAULT_APPEARANCE: Appearance = {
  background: null,
  backgroundOpacity: 100,
  surfaceOpacity: 100,
};

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function loadAppearance(): Appearance {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_APPEARANCE };
    }
    const parsed = JSON.parse(raw) as Partial<Appearance> & { windowOpacity?: number };
    return {
      background: typeof parsed.background === 'string' && parsed.background.startsWith('file:') ? parsed.background : null,
      backgroundOpacity: clamp(parsed.backgroundOpacity, 0, 100, DEFAULT_APPEARANCE.backgroundOpacity),
      surfaceOpacity: clamp(parsed.surfaceOpacity ?? parsed.windowOpacity, 0, 100, DEFAULT_APPEARANCE.surfaceOpacity),
    };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

export function saveAppearance(appearance: Appearance): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appearance));
  } catch {
    // localStorage 不可用时仅保留本次会话
  }
}
