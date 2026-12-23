<script lang="ts">
  import type { ProbePayload } from '../../../shared/api';
  import type { ThemeMode } from '../lib/types';
  import type { Appearance } from '../lib/appearance';
  import { fmtMb } from '../lib/format';
  import ScreenshotPicker from '../components/ScreenshotPicker.svelte';

  interface Props {
    probe: ProbePayload | null;
    themeMode: ThemeMode;
    username: string;
    appearance: Appearance;
    onThemeChange: (mode: ThemeMode) => void;
    onUsernameChange: (value: string) => void;
    onAppearanceChange: (appearance: Appearance) => void;
    onPickBackground: () => void;
    onPickGameDir: () => void;
  }

  let { probe, themeMode, username, appearance, onThemeChange, onUsernameChange, onAppearanceChange, onPickBackground, onPickGameDir }: Props = $props();

  const themes: Array<{ id: ThemeMode; label: string }> = [
    { id: 'auto', label: '自动' },
    { id: 'light', label: '浅色' },
    { id: 'dark', label: '深色' },
  ];

  const backgroundStyle = $derived(appearance.background ? `background-image:url("${appearance.background}")` : '');
  let showScreenshots = $state(false);

  async function chooseScreenshot(sourcePath: string): Promise<void> {
    const url = await window.qcl.chooseBackgroundScreenshot(sourcePath);
    if (url) onAppearanceChange({ ...appearance, background: url });
  }
</script>

<div class="settings-grid">
  <section class="panel settings-card wide">
    <div class="panel-head"><div class="panel-title">外观</div></div>

    <div class="appearance-grid">
      <div class="appearance-block">
        <span class="field-label">主题</span>
        <div class="theme-cards">
          {#each themes as theme (theme.id)}
            <button class="theme-card" class:active={themeMode === theme.id} type="button" onclick={() => onThemeChange(theme.id)}>
              <span class="theme-preview" class:light={theme.id === 'light'} class:dark={theme.id === 'dark'} class:auto={theme.id === 'auto'}>
                <i></i><i></i><i></i>
              </span>
              <strong>{theme.label}</strong>
            </button>
          {/each}
        </div>
      </div>

      <div class="appearance-block">
        <span class="field-label">背景</span>
        <div class="background-preview">
          {#if appearance.background}
            <div class="background-image" style={backgroundStyle} style:opacity={`${appearance.backgroundOpacity / 100}`}></div>
          {:else}
            <span>未设置背景</span>
          {/if}
        </div>
        <div class="background-actions">
          <button class="btn small" type="button" onclick={onPickBackground}>选择图片</button>
          <button class="btn small" type="button" onclick={() => (showScreenshots = true)}>游戏截图</button>
          {#if appearance.background}
            <button class="btn small ghost" type="button" onclick={() => onAppearanceChange({ ...appearance, background: null })}>清除</button>
          {/if}
        </div>
        <div class="window-opacity">
          <label class="range-field">
            <span>图片透明度</span>
            <input
              type="range"
              min="0"
              max="100"
              value={appearance.backgroundOpacity}
              oninput={(event) => onAppearanceChange({ ...appearance, backgroundOpacity: Number((event.currentTarget as HTMLInputElement).value) })}
            />
            <output>{appearance.backgroundOpacity}%</output>
          </label>
          <label class="range-field">
            <span>界面透明度</span>
            <input
              type="range"
              min="0"
              max="100"
              value={appearance.surfaceOpacity}
              oninput={(event) => onAppearanceChange({ ...appearance, surfaceOpacity: Number((event.currentTarget as HTMLInputElement).value) })}
            />
            <output>{appearance.surfaceOpacity}%</output>
          </label>
          <p class="muted">界面透明度只影响背景与面板，文字和边框保持不透明；0% 时仅保留文字与边框。</p>
        </div>
      </div>
    </div>
  </section>

  <section class="panel settings-card">
    <div class="panel-head"><div class="panel-title">账户</div></div>
    <label class="field">
      <span>用户名</span>
      <input value={username} maxlength="16" spellcheck={false} oninput={(event) => onUsernameChange((event.currentTarget as HTMLInputElement).value)} />
    </label>
  </section>

  <section class="panel settings-card">
    <div class="panel-head"><div class="panel-title">目录</div></div>
    {#if probe}
      <div class="path-block">
        <span>游戏目录</span>
        <code>{probe.paths.gameDir}</code>
      </div>
      <div class="path-block">
        <span>数据目录</span>
        <code>{probe.paths.dataDir}</code>
      </div>
      <button class="btn full" type="button" onclick={onPickGameDir}>更改游戏目录</button>
    {:else}
      <div class="skeleton-block">正在读取</div>
    {/if}
  </section>

  <section class="panel settings-card wide">
    <div class="panel-head"><div class="panel-title">Java</div></div>
    {#if probe}
      <div class="java-list">
        {#each probe.java as java (java.path)}
          <div class="java-row">
            <div class="java-main">
              <strong>Java {java.major}</strong>
              <span class="muted">{java.vendor}</span>
            </div>
            <div class="chip-row">
              <span class="chip">{java.is64Bit ? '64-bit' : '32-bit'}</span>
              {#if java.capabilities.generationalZgc}<span class="chip">分代 ZGC</span>
              {:else if java.capabilities.zgc}<span class="chip">ZGC</span>{/if}
              {#if java.capabilities.shenandoah}<span class="chip">Shenandoah</span>{/if}
              {#if java.capabilities.autoCreateSharedArchive}<span class="chip">AutoCDS</span>{/if}
            </div>
            <code class="java-path">{java.path}</code>
          </div>
        {/each}
        {#if probe.java.length === 0}<div class="empty-inline">未发现 Java</div>{/if}
      </div>
      <div class="java-summary">{probe.probe.os} {probe.probe.arch} · {probe.probe.physicalCores}C / {probe.probe.logicalCores}T · {fmtMb(probe.probe.totalRamMb)}</div>
    {:else}
      <div class="skeleton-block">正在读取</div>
    {/if}
  </section>

  <section class="panel settings-card wide">
    <div class="panel-head"><div class="panel-title">关于</div></div>
    <div class="about-row">
      <strong>QCL 2.0</strong>
      <span class="muted">Electron · Svelte 5 · Vite 8</span>
    </div>
  </section>
</div>

<ScreenshotPicker open={showScreenshots} onClose={() => (showScreenshots = false)} onChoose={chooseScreenshot} />
