<script lang="ts">
  import type { ActiveLaunchInfo, InstanceSummary } from '@qcl/service';
  import type { Tab, ThemeMode } from '../lib/types';

  interface Props {
    tab: Tab;
    instances: InstanceSummary[];
    selected: InstanceSummary | null;
    username: string;
    themeMode: ThemeMode;
    busy: string | null;
    running: ActiveLaunchInfo | null;
    onUsernameChange: (value: string) => void;
    onSelectInstance: (id: string) => void;
    onThemeChange: (mode: ThemeMode) => void;
    onRefresh: () => void;
  }

  let {
    tab,
    instances,
    selected,
    username,
    themeMode,
    busy,
    running,
    onUsernameChange,
    onSelectInstance,
    onThemeChange,
    onRefresh,
  }: Props = $props();

  const titles: Record<Tab, string> = {
    home: '首页',
    instances: '实例',
    market: '资源',
    settings: '设置',
  };

  const themeLabel: Record<ThemeMode, string> = { auto: '自动', light: '浅色', dark: '深色' };

  function cycleTheme(): void {
    if (themeMode === 'auto') onThemeChange('light');
    else if (themeMode === 'light') onThemeChange('dark');
    else onThemeChange('auto');
  }
</script>

<header class="topbar">
  <div class="topbar-title">
    <h1>{titles[tab]}</h1>
    {#if running}<span class="running-badge"><span class="live-dot"></span> 运行中</span>{/if}
  </div>

  <div class="topbar-actions">
    <label class="instance-picker">
      <span>实例</span>
      <select value={selected?.id ?? ''} onchange={(event) => onSelectInstance((event.currentTarget as HTMLSelectElement).value)}>
        {#if instances.length === 0}<option value="">无实例</option>{/if}
        {#each instances as instance (instance.id)}
          <option value={instance.id}>{instance.id}</option>
        {/each}
      </select>
    </label>
    <label class="user-field">
      <span>用户</span>
      <input value={username} maxlength={16} spellcheck={false} oninput={(event) => onUsernameChange((event.currentTarget as HTMLInputElement).value)} />
    </label>
    <button class="icon-btn" type="button" title={`主题：${themeLabel[themeMode]}`} onclick={cycleTheme} aria-label={`主题：${themeLabel[themeMode]}`}>
      {#if themeMode === 'auto'}
        <svg viewBox="0 0 24 24"><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.7" /></svg>
      {:else if themeMode === 'light'}
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="1.7" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /></svg>
      {:else}
        <svg viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" /></svg>
      {/if}
    </button>
    <button class="icon-btn" type="button" onclick={onRefresh} disabled={busy !== null} title="刷新" aria-label="刷新">
      <svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 6M20 4v7h-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
    </button>
  </div>
</header>
