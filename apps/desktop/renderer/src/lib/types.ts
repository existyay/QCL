export type Tab = 'home' | 'instances' | 'market' | 'settings';
export type ThemeMode = 'auto' | 'light' | 'dark';
export type ResourceTab = 'mod' | 'resourcepack' | 'shader';

export interface LogEntry {
  id: number;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}
