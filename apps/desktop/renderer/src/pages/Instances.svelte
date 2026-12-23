<script lang="ts">
  import type { ActiveLaunchInfo, InstanceSummary, LaunchExitEvent, LaunchPreview } from '@qcl/service';
  import type { AllocationMode, GcKind } from '@qcl/tuning';
  import type { LogEntry } from '../lib/types';
  import type { PackAnalyzePayload } from '../../../shared/api';
  import { ALLOCATION_LABELS, fmtBytes, PACK_LABELS } from '../lib/format';
  import LogConsole from '../components/LogConsole.svelte';
  import PlanPanel from '../components/PlanPanel.svelte';
  import InstallVersionDialog from '../components/InstallVersionDialog.svelte';

  interface Props {
    instances: InstanceSummary[];
    selected: InstanceSummary | null;
    draft: import('../lib/profile').Draft;
    preview: LaunchPreview | null;
    running: ActiveLaunchInfo | null;
    lastExit: LaunchExitEvent | null;
    logs: LogEntry[];
    busy: string | null;
    pack: PackAnalyzePayload | null;
    installProgress: import('@qcl/core').InstallProgress | null;
    onSelect: (id: string) => void;
    onPreview: () => void;
    onLaunch: () => void;
    onStop: () => void;
    onReset: () => void;
    onPickPack: () => void;
    onApplyPack: () => void;
    onClearLogs: () => void;
    onInstallVersion: (versionId: string) => Promise<void>;
  }

  let {
    instances,
    selected,
    draft = $bindable(),
    preview,
    running,
    lastExit,
    logs,
    busy,
    pack,
    installProgress,
    onSelect,
    onPreview,
    onLaunch,
    onStop,
    onReset,
    onPickPack,
    onApplyPack,
    onClearLogs,
    onInstallVersion,
  }: Props = $props();

  type ConfigTab = 'core' | 'memory' | 'runtime' | 'game';

  let showInstall = $state(false);
  let configTab = $state<ConfigTab>('core');

  const configTabs: Array<{ id: ConfigTab; label: string }> = [
    { id: 'core', label: '核心' },
    { id: 'memory', label: '内存' },
    { id: 'runtime', label: '运行' },
    { id: 'game', label: '游戏' },
  ];

  const runningSelected = $derived(running !== null && running.versionId === selected?.id);

  const gcOptions: Array<{ value: GcKind | 'auto'; label: string }> = [
    { value: 'auto', label: '自动' },
    { value: 'g1', label: 'G1GC' },
    { value: 'zgc', label: 'ZGC' },
    { value: 'shenandoah', label: 'Shenandoah' },
    { value: 'parallel', label: 'ParallelGC' },
    { value: 'serial', label: 'SerialGC' },
  ];

  function applyPreset(mode: AllocationMode): void {
    draft = {
      ...draft,
      allocation: mode,
      gc: 'auto',
      pretouch: mode !== 'conservative',
      stringDedup: true,
      cdsMode: mode === 'conservative' ? 'off' : 'auto',
    };
  }

  async function installVersion(versionId: string): Promise<void> {
    await onInstallVersion(versionId);
    showInstall = false;
  }
</script>

<div class="instances-page">
  <section class="panel instance-switcher">
    <div class="instance-tab-list">
      {#each instances as instance (instance.id)}
        <button
          class="instance-tab"
          class:active={instance.id === selected?.id}
          type="button"
          onclick={() => onSelect(instance.id)}
        >
          <span class="instance-tab-mark"></span>
          <span class="instance-tab-text">
            <strong>{instance.id}</strong>
            <small>{instance.loader} · MC {instance.minecraftVersion ?? '—'}</small>
          </span>
        </button>
      {/each}
      {#if instances.length === 0}<span class="muted instance-tab-empty">暂无实例</span>{/if}
    </div>
    <button class="btn small" type="button" onclick={() => (showInstall = true)}>安装版本</button>
  </section>

  {#if !selected}
    <div class="panel empty-panel">
      <h2>暂无实例</h2>
      <p>安装 Minecraft 版本后，在这里调整每个实例的启动参数。</p>
      <button class="btn primary" type="button" onclick={() => (showInstall = true)}>安装版本</button>
    </div>
  {:else if selected.error}
    <div class="panel empty-panel">
      <h2>{selected.id}</h2>
      <p class="danger-text">{selected.error}</p>
    </div>
  {:else}
    <div class="detail-header">
      <div>
        <div class="detail-title-row">
          <h2>{selected.id}</h2>
          {#if runningSelected}<span class="status-pill live"><span class="live-dot"></span> 运行中</span>{/if}
        </div>
        <div class="chip-row">
          <span class="chip">{selected.loader}{selected.loaderVersion ? ` ${selected.loaderVersion}` : ''}</span>
          <span class="chip">MC {selected.minecraftVersion ?? '—'}</span>
          <span class="chip">{selected.modCount} mods</span>
          <span class="chip">{fmtBytes(selected.modBytes)}</span>
          <span class="chip">Java {selected.javaMajor}+</span>
          <span class="chip">{selected.hasProfile ? '独立配置' : '默认配置'}</span>
        </div>
      </div>
      <div class="detail-actions">
        <button class="btn" type="button" onclick={onPreview} disabled={busy !== null || runningSelected}>
          {busy === 'preview' ? '计算中' : '预演'}
        </button>
        {#if runningSelected}
          <button class="btn danger" type="button" onclick={onStop} disabled={busy === 'stop'}>停止</button>
        {:else}
          <button class="btn primary" type="button" onclick={onLaunch} disabled={busy !== null || running !== null}>
            {busy === 'launch' ? '启动中' : '启动'}
          </button>
        {/if}
      </div>
    </div>

    <div class="tuning-layout">
      <section class="panel editor-panel">
        <div class="editor-tabs" role="tablist" aria-label="启动配置">
          {#each configTabs as tab (tab.id)}
            <button
              type="button"
              role="tab"
              aria-selected={configTab === tab.id}
              class:active={configTab === tab.id}
              onclick={() => (configTab = tab.id)}
            >
              {tab.label}
            </button>
          {/each}
        </div>

        <div class="editor-body">
          {#if configTab === 'core'}
            <div class="preset-row">
              {#each ['conservative', 'balanced', 'aggressive'] as mode (mode)}
                <button class="preset" class:active={draft.allocation === mode} type="button" onclick={() => applyPreset(mode as AllocationMode)}>
                  {ALLOCATION_LABELS[mode] ?? mode}
                </button>
              {/each}
            </div>

            <div class="form-grid cols-3">
              <label><span>分配策略</span>
                <select bind:value={draft.allocation}>
                  <option value="conservative">保守</option>
                  <option value="balanced">均衡</option>
                  <option value="aggressive">激进</option>
                </select>
              </label>
              <label><span>GC</span>
                <select bind:value={draft.gc}>
                  {#each gcOptions as option (option.value)}<option value={option.value}>{option.label}</option>{/each}
                </select>
              </label>
              <label><span>整合包</span>
                <select bind:value={draft.packProfile}>
                  <option value="">自动</option>
                  <option value="vanilla">原版</option>
                  <option value="light">轻量</option>
                  <option value="heavy">大型</option>
                  <option value="insane">超大型</option>
                  <option value="mega">巨型</option>
                </select>
              </label>
            </div>

            {#if pack}
              <div class="pack-banner">
                <div>
                  <strong>{pack.analysis.name}</strong>
                  <span class="muted">{pack.analysis.format} · MC {pack.analysis.minecraftVersion} · {pack.analysis.fileCount} 个文件</span>
                </div>
                <button class="btn small primary" type="button" onclick={onApplyPack}>应用</button>
              </div>
            {/if}
          {:else if configTab === 'memory'}
            <div class="form-grid cols-3">
              <label><span>模式</span>
                <select bind:value={draft.memoryMode}>
                  <option value="auto">自动</option>
                  <option value="manual">手动</option>
                </select>
              </label>
              <label><span>最大堆 MB</span>
                <input type="number" min="512" step="256" bind:value={draft.maxMb} disabled={draft.memoryMode !== 'manual'} placeholder="自动" />
              </label>
              <label><span>初始堆 MB</span>
                <input type="number" min="0" step="256" bind:value={draft.minMb} disabled={draft.memoryMode !== 'manual'} placeholder={draft.pretouch ? '等于最大堆' : '自动'} />
              </label>
              <label><span>直接内存 MB</span>
                <input type="number" min="256" step="256" bind:value={draft.directMemoryMb} placeholder="自动" />
              </label>
              <label><span>代码缓存 MB</span>
                <input type="number" min="64" step="64" bind:value={draft.codeCacheMb} placeholder="自动" />
              </label>
            </div>
            <div class="toggle-row">
              <label class="toggle"><input type="checkbox" bind:checked={draft.pretouch} /><span>预触内存</span></label>
              <label class="toggle"><input type="checkbox" bind:checked={draft.stringDedup} /><span>字符串去重</span></label>
            </div>
          {:else if configTab === 'runtime'}
            <div class="form-grid cols-3">
              <label><span>编译阈值</span>
                <input type="number" min="0.1" max="10" step="0.05" bind:value={draft.compileScaling} placeholder="自动" />
              </label>
              <label><span>CDS</span>
                <select bind:value={draft.cdsMode}>
                  <option value="auto">自动</option>
                  <option value="off">关闭</option>
                  <option value="use">仅使用</option>
                  <option value="create">创建</option>
                </select>
              </label>
              <label><span>大页</span>
                <select bind:value={draft.hugePages}>
                  <option value="off">关闭</option>
                  <option value="transparent">透明大页</option>
                  <option value="explicit">显式大页</option>
                </select>
              </label>
              <label><span>CPU 亲和性</span>
                <input bind:value={draft.cpuAffinity} placeholder="0-3,6" spellcheck={false} />
              </label>
              <label><span>进程优先级</span>
                <select bind:value={draft.cpuPriority}>
                  <option value="normal">普通</option>
                  <option value="aboveNormal">较高</option>
                  <option value="high">高</option>
                </select>
              </label>
              <label><span>Java 路径</span>
                <input bind:value={draft.javaPath} placeholder="自动" spellcheck={false} />
              </label>
            </div>
          {:else}
            <div class="form-grid cols-3">
              <label><span>宽度</span><input type="number" min="320" step="10" bind:value={draft.width} placeholder="默认" /></label>
              <label><span>高度</span><input type="number" min="240" step="10" bind:value={draft.height} placeholder="默认" /></label>
              <label class="toggle inline"><input type="checkbox" bind:checked={draft.fullscreen} /><span>全屏</span></label>
              <label><span>配置名称</span><input bind:value={draft.label} placeholder="可选" /></label>
            </div>
            <div class="form-grid cols-2">
              <label><span>附加 JVM 参数</span>
                <textarea rows="4" bind:value={draft.extraJvmArgs} placeholder="-Dkey=value" spellcheck={false}></textarea>
              </label>
              <label><span>附加游戏参数</span>
                <textarea rows="4" bind:value={draft.extraGameArgs} placeholder="--arg" spellcheck={false}></textarea>
              </label>
            </div>
          {/if}
        </div>

        <div class="tuning-footer">
          <button class="btn small" type="button" onclick={onReset} disabled={busy !== null || runningSelected}>重置</button>
          <button class="btn small" type="button" onclick={onPickPack}>分析整合包</button>
          <span class="muted">{selected.loader} · {PACK_LABELS[selected.packClass] ?? selected.packClass}</span>
        </div>
      </section>

      <PlanPanel {preview} {busy} onPreview={onPreview} />
    </div>

    <LogConsole {logs} {running} {lastExit} onClear={onClearLogs} onStop={onStop} />
  {/if}
</div>

<InstallVersionDialog open={showInstall} {busy} {installProgress} onClose={() => (showInstall = false)} onInstall={installVersion} />
