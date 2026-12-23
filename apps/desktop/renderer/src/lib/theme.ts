import type { ThemeMode } from './types';

const STORAGE_KEY = 'qcl.theme';

export function loadThemeMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'auto' || stored === 'light' || stored === 'dark') return stored;
  } catch {
    // localStorage 不可用时使用自动
  }
  return 'auto';
}

/**
 * 应用主题并返回清理函数。
 * - auto：跟随系统 prefers-color-scheme，并监听系统切换
 * - light / dark：强制覆盖
 */
export function watchTheme(mode: ThemeMode): () => void {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = (): void => {
    const resolved = mode === 'auto' ? (media.matches ? 'dark' : 'light') : mode;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // 忽略存储失败
    }
  };
  apply();
  if (mode !== 'auto') return () => undefined;
  const onChange = (): void => apply();
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
