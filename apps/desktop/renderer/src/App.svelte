<script lang="ts">
  import { onMount } from 'svelte';
  import type { InstallProgress } from '@qcl/core';
  import type { ActiveLaunchInfo, InstanceSummary, LaunchExitEvent, LaunchLogEvent, LaunchPreview } from '@qcl/service';
  import type { PackAnalyzePayload, ProbePayload } from '../../shared/api';
  import type { LogEntry, Tab, ThemeMode } from './lib/types';
  import { draftToProfile, emptyDraft, profileToDraft, type Draft } from './lib/profile';
  import { errorMessage, fmtDuration } from './lib/format';
  import { loadThemeMode, watchTheme } from './lib/theme';
  import { loadAppearance, saveAppearance, type Appearance } from './lib/appearance';
  import Sidebar from './components/Sidebar.svelte';
  import Topbar from './components/Topbar.svelte';
  import Home from './pages/Home.svelte';
  import Instances from './pages/Instances.svelte';
  import Market from './pages/Market.svelte';
  import Settings from './pages/Settings.svelte';

  let tab = $state<Tab>('home');
  let probe = $state<ProbePayload | null>(null);
  let instances = $state<InstanceSummary[]>([]);
  let selectedId = $state<string | null>(null);
  let draft = $state<Draft>(emptyDraft());
  let preview = $state<LaunchPreview | null>(null);
  let logs = $state<LogEntry[]>([]);
  let running = $state<ActiveLaunchInfo | null>(null);
  let lastExit = $state<LaunchExitEvent | null>(null);
  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let installProgress = $state<InstallProgress | null>(null);
  let pack = $state<PackAnalyzePayload | null>(null);
  let username = $state('Steve');
  let themeMode = $state<ThemeMode>('auto');
  let appearance = $state<Appearance>({ background: null, backgroundOpacity: 100, surfaceOpacity: 100 });
  let windowMaximized = $state(false);
  let logSeq = 0;

  const selected = $derived(instances.find((instance) => instance.id === selectedId) ?? null);

  function applyInstances(list: InstanceSummary[]): void {
    instances = list;
    if (selectedId && list.some((instance) => instance.id === selectedId)) return;
    const first = list.find((instance) => !instance.error) ?? list[0];
    if (first) {
      selectedId = first.id;
      draft = profileToDraft(first.profile);
      preview = null;
      logs = [];
      lastExit = null;
    } else {
      selectedId = null;
      draft = emptyDraft();
    }
  }

  async function refreshProbe(): Promise<void> {
    try {
      probe = await window.qcl.probe();
    } catch (err) {
      error = errorMessage(err);
    }
  }

  async function refreshInstances(): Promise<void> {
    try {
      applyInstances(await window.qcl.listInstances());
    } catch (err) {
      error = errorMessage(err);
    }
  }

  function selectInstance(id: string): void {
    const instance = instances.find((item) => item.id === id);
    if (!instance) return;
    selectedId = id;
    draft = profileToDraft(instance.profile);
    preview = null;
    logs = [];
    lastExit = null;
    error = null;
    notice = null;
    pack = null;
  }

  function navigate(next: Tab): void {
    tab = next;
    notice = null;
    error = null;
  }

  async function saveProfile(): Promise<void> {
    if (!selectedId) return;
    await window.qcl.saveProfile(selectedId, draftToProfile(draft));
  }

  async function handlePreview(): Promise<void> {
    if (!selectedId) return;
    busy = 'preview';
    error = null;
    notice = null;
    try {
      await saveProfile();
      preview = await window.qcl.preview(selectedId, username);
      notice = `预演完成 · 堆 ${preview.plan.heapMb} MB · ${preview.plan.gcKind.toUpperCase()}`;
    } catch (err) {
      preview = null;
      error = errorMessage(err);
    } finally {
      busy = null;
    }
  }

  async function handleLaunch(): Promise<void> {
    if (!selectedId) return;
    busy = 'launch';
    error = null;
    notice = null;
    lastExit = null;
    logs = [];
    try {
      await saveProfile();
      const info = await window.qcl.launch(selectedId, username);
      running = info;
      notice = `已启动 · PID ${info.pid ?? '?'}`;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = null;
    }
  }

  async function handleStop(): Promise<void> {
    busy = 'stop';
    try {
      await window.qcl.stop();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = null;
    }
  }

  async function handleReset(): Promise<void> {
    if (!selectedId) return;
    busy = 'reset';
    try {
      await window.qcl.resetProfile(selectedId);
      draft = emptyDraft();
      preview = null;
      notice = '已重置配置';
      await refreshInstances();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = null;
    }
  }

  async function handleInstallVersion(versionId: string): Promise<void> {
    busy = 'install';
    installProgress = null;
    error = null;
    try {
      const result = await window.qcl.install(versionId);
      notice = `已安装 ${result.versionId}`;
      await refreshInstances();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      busy = null;
    }
  }

  async function handlePickGameDir(): Promise<void> {
    try {
      const dir = await window.qcl.pickGameDir();
      if (dir) {
        notice = '游戏目录已更新';
        await refreshProbe();
        await refreshInstances();
      }
    } catch (err) {
      error = errorMessage(err);
    }
  }

  async function handlePickPack(): Promise<void> {
    try {
      const result = await window.qcl.pickAndAnalyzePack();
      if (result) {
        pack = result;
        notice = `已分析 ${result.analysis.name}`;
      }
    } catch (err) {
      error = errorMessage(err);
    }
  }

  function handleApplyPack(): void {
    if (!pack) return;
    const allowed = ['vanilla', 'light', 'heavy', 'insane', 'mega'];
    const packClass = allowed.includes(pack.analysis.packClass) ? (pack.analysis.packClass as Draft['packProfile']) : draft.packProfile;
    draft = {
      ...draft,
      allocation: 'aggressive',
      gc: 'auto',
      pretouch: true,
      stringDedup: true,
      cdsMode: 'auto',
      packProfile: packClass,
      modCount: String(Math.max(pack.analysis.fileCount, pack.analysis.requiredFileCount)),
    };
    notice = '已应用整合包配置';
  }

  function clearLogs(): void {
    logs = [];
  }

  onMount(() => {
    username = localStorage.getItem('qcl.username') ?? 'Steve';
    themeMode = loadThemeMode();
    appearance = loadAppearance();
    void refreshProbe();
    void refreshInstances();

    const unsubscribeLog = window.qcl.onLog((event: LaunchLogEvent) => {
      logSeq += 1;
      logs = [...logs, { id: logSeq, stream: event.stream, text: event.text }].slice(-4000);
    });
    const unsubscribeExit = window.qcl.onExit((event: LaunchExitEvent) => {
      running = null;
      lastExit = event;
      busy = null;
      notice = event.error
        ? `启动失败：${event.error}`
        : `游戏已退出 · ${event.code ?? 'null'} · ${fmtDuration(event.durationMs)}`;
    });
    const unsubscribeInstall = window.qcl.onInstallProgress((progress: InstallProgress) => {
      installProgress = progress;
    });
    const unsubscribeChanged = window.qcl.onInstancesChanged(() => {
      void refreshInstances();
      void refreshProbe();
    });
    const unsubscribeWindow = window.qcl.onWindowMaximized((maximized: boolean) => {
      windowMaximized = maximized;
    });
    void window.qcl.isWindowMaximized().then((maximized) => (windowMaximized = maximized));

    return () => {
      unsubscribeLog();
      unsubscribeExit();
      unsubscribeInstall();
      unsubscribeChanged();
      unsubscribeWindow();
    };
  });

  $effect(() => {
    const cleanup = watchTheme(themeMode);
    return cleanup;
  });

  $effect(() => {
    try {
      localStorage.setItem('qcl.username', username);
    } catch {
      // 忽略存储失败
    }
  });

  $effect(() => {
    saveAppearance(appearance);
    const root = document.documentElement;
    root.style.setProperty('--surface-opacity', String(Math.min(1, Math.max(0, appearance.surfaceOpacity / 100))));
    root.style.setProperty('--bg-image-opacity', String(Math.min(1, Math.max(0, appearance.backgroundOpacity / 100))));
  });

  $effect(() => {
    if (!notice) return;
    const current = notice;
    const timer = setTimeout(() => {
      if (notice === current) notice = null;
    }, 7000);
    return () => clearTimeout(timer);
  });

  async function handlePickBackground(): Promise<void> {
    try {
      const url = await window.qcl.pickBackground();
      if (url) appearance = { ...appearance, background: url };
    } catch (err) {
      error = errorMessage(err);
    }
  }
</script>

<div class="app-surface"></div>
<div class="app-backdrop" style:background-image={appearance.background ? `url("${appearance.background}")` : 'none'}></div>

<div class="app-window">
  <header class="window-titlebar">
    <div class="window-titlebar-brand">
      <span class="window-titlebar-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none"><path d="M13.5 2 5 13.2h5.2L9.4 22 19 9.9h-5.4L13.5 2Z" fill="currentColor" /></svg>
      </span>
      <span>QCL</span>
    </div>
    <div class="window-controls" role="group" aria-label="窗口控制">
      <button type="button" class="window-control" aria-label="最小化" title="最小化" onclick={() => window.qcl.windowAction('minimize')}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg>
      </button>
      <button
        type="button"
        class="window-control"
        aria-label={windowMaximized ? '还原' : '最大化'}
        title={windowMaximized ? '还原' : '最大化'}
        onclick={() => window.qcl.windowAction('toggle-maximize')}
      >
        {#if windowMaximized}
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.5" y="5.5" width="8" height="8" rx="1" /><path d="M5.5 5.5V3.5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2" /></svg>
        {:else}
          <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="3" width="10" height="10" rx="1.2" /></svg>
        {/if}
      </button>
      <button type="button" class="window-control window-close" aria-label="关闭" title="关闭" onclick={() => window.qcl.windowAction('close')}>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 3.5 9 9M12.5 3.5l-9 9" /></svg>
      </button>
    </div>
  </header>

  <div class="app-shell" class:custom-bg={appearance.background !== null}>
  <Sidebar {tab} {running} onNavigate={navigate} />

  <div class="workspace">
    <Topbar
      {tab}
      {instances}
      {selected}
      {username}
      {themeMode}
      {busy}
      {running}
      onUsernameChange={(value) => (username = value)}
      onSelectInstance={selectInstance}
      onThemeChange={(mode) => (themeMode = mode)}
      onRefresh={() => void refreshInstances()}
    />

    {#if error}
      <div class="alert error global">
        <span>{error}</span>
        <button type="button" onclick={() => (error = null)}>关闭</button>
      </div>
    {/if}
    {#if notice}
      <div class="alert notice global">
        <span>{notice}</span>
        <button type="button" onclick={() => (notice = null)}>关闭</button>
      </div>
    {/if}

    <main class="page">
      {#if tab === 'home'}
        <Home
          {instances}
          {selected}
          {preview}
          {running}
          {lastExit}
          {probe}
          {busy}
          onLaunch={handleLaunch}
          onStop={handleStop}
          onPreview={handlePreview}
          onNavigate={navigate}
          onSelect={selectInstance}
        />
      {:else if tab === 'instances'}
        <Instances
          {instances}
          {selected}
          bind:draft
          {preview}
          {running}
          {lastExit}
          {logs}
          {busy}
          {pack}
          {installProgress}
          onSelect={selectInstance}
          onPreview={handlePreview}
          onLaunch={handleLaunch}
          onStop={handleStop}
          onReset={handleReset}
          onPickPack={handlePickPack}
          onApplyPack={handleApplyPack}
          onClearLogs={clearLogs}
          onInstallVersion={handleInstallVersion}
        />
      {:else if tab === 'market'}
        <Market
          {selected}
          onNotice={(message) => (notice = message)}
          onError={(message) => (error = message)}
          onRefreshInstances={refreshInstances}
        />
      {:else}
        <Settings
          {probe}
          {themeMode}
          {username}
          {appearance}
          onThemeChange={(mode) => (themeMode = mode)}
          onUsernameChange={(value) => (username = value)}
          onAppearanceChange={(next) => (appearance = next)}
          onPickBackground={handlePickBackground}
          onPickGameDir={handlePickGameDir}
        />
      {/if}
    </main>
  </div>
  </div>
</div>
