<script lang="ts">
  import type { ActiveLaunchInfo, InstanceSummary, LaunchExitEvent, LaunchPreview } from '@qcl/service';
  import type { ProbePayload } from '../../../shared/api';
  import type { Tab } from '../lib/types';
  import { fmtDuration, fmtMb, gcName } from '../lib/format';

  interface Props {
    instances: InstanceSummary[];
    selected: InstanceSummary | null;
    preview: LaunchPreview | null;
    running: ActiveLaunchInfo | null;
    lastExit: LaunchExitEvent | null;
    probe: ProbePayload | null;
    busy: string | null;
    onLaunch: () => void;
    onStop: () => void;
    onPreview: () => void;
    onNavigate: (tab: Tab) => void;
    onSelect: (id: string) => void;
  }

  let {
    instances,
    selected,
    preview,
    running,
    lastExit,
    probe,
    busy,
    onLaunch,
    onStop,
    onPreview,
    onNavigate,
    onSelect,
  }: Props = $props();

  const runningSelected = $derived(running !== null && running.versionId === selected?.id);
  const java = $derived(probe?.java ?? []);
  const bestJava = $derived(java.length > 0 ? java[java.length - 1] : null);
  const heap = $derived(preview ? fmtMb(preview.plan.heapMb) : selected?.javaMajor ? '自动' : '—');
  const gc = $derived(preview ? gcName(preview.plan.gcKind) : '自动');
  const javaMajor = $derived(preview ? preview.java.major : selected?.javaMajor);

  function avatar(instance: InstanceSummary): string {
    if (instance.loader === 'vanilla') return 'VA';
    return instance.loader.slice(0, 2).toUpperCase();
  }
</script>

<div class="home-layout">
  <aside class="panel home-rail">
    <div class="panel-head">
      <div class="panel-title">实例</div>
      <button class="btn small" type="button" onclick={() => onNavigate('instances')}>管理</button>
    </div>

    <div class="home-instance-list">
      {#if instances.length === 0}
        <div class="empty-inline">暂无实例</div>
      {:else}
        {#each instances as instance (instance.id)}
          <button
            class="home-instance"
            class:active={selected?.id === instance.id}
            type="button"
            disabled={Boolean(instance.error)}
            onclick={() => onSelect(instance.id)}
          >
            <span class="instance-avatar">{avatar(instance)}</span>
            <span class="home-instance-info">
              <strong>{instance.id}</strong>
              <small>{instance.loader} · MC {instance.minecraftVersion ?? '—'} · {instance.modCount} mods</small>
            </span>
            {#if running?.versionId === instance.id}
              <span class="status-dot live"></span>
            {/if}
          </button>
        {/each}
      {/if}
    </div>

    <div class="home-rail-foot">
      <button class="btn full" type="button" onclick={() => onNavigate('instances')}>安装版本</button>
    </div>
  </aside>

  <div class="home-main">
    {#if selected}
      <section class="launch-card">
        <div class="launch-head">
          <div class="launch-identity">
            <span class="section-label">当前实例</span>
            <h2>{selected.id}</h2>
            <div class="chip-row">
              <span class="chip">{selected.loader}{selected.loaderVersion ? ` ${selected.loaderVersion}` : ''}</span>
              <span class="chip">MC {selected.minecraftVersion ?? '—'}</span>
              <span class="chip">{selected.modCount} mods</span>
              <span class="chip">Java {selected.javaMajor}+</span>
            </div>
          </div>
          {#if runningSelected}
            <span class="status-pill live"><span class="live-dot"></span> 运行中</span>
          {:else if lastExit}
            <span class="status-pill">已退出 · {fmtDuration(lastExit.durationMs)}</span>
          {/if}
        </div>

        <div class="launch-metrics">
          <div><span>堆</span><strong>{heap}</strong></div>
          <div><span>GC</span><strong>{gc}</strong></div>
          <div><span>Java</span><strong>{javaMajor ?? '—'}</strong></div>
          <div><span>Mods</span><strong>{selected.modCount}</strong></div>
        </div>

        <div class="launch-actions">
          {#if runningSelected}
            <button class="btn primary large" type="button" onclick={onStop} disabled={busy === 'stop'}>停止</button>
          {:else}
            <button class="btn primary large" type="button" onclick={onLaunch} disabled={busy !== null || running !== null}>
              {busy === 'launch' ? '启动中' : '启动'}
            </button>
          {/if}
          <button class="btn large" type="button" onclick={onPreview} disabled={busy !== null || runningSelected}>生成计划</button>
          <button class="btn large" type="button" onclick={() => onNavigate('instances')}>调整配置</button>
        </div>
      </section>

      <section class="panel system-strip">
        {#if probe}
          <div class="system-strip-memory">
            <span class="field-label">可用内存</span>
            <div class="system-memory-value">
              <strong>{fmtMb(probe.probe.availableRamMb)}</strong>
              <span class="muted">/ {fmtMb(probe.probe.totalRamMb)}</span>
            </div>
            <div class="meter">
              <div class="meter-fill" style={`width:${Math.min(100, (probe.probe.availableRamMb / Math.max(1, probe.probe.totalRamMb)) * 100)}%`}></div>
            </div>
          </div>
          <div class="system-strip-stats">
            <div><span>CPU</span><strong>{probe.probe.physicalCores}C / {probe.probe.logicalCores}T</strong></div>
            <div><span>Java</span><strong>{probe.java.length}</strong></div>
            <div><span>GC</span><strong>{bestJava?.capabilities.generationalZgc ? '分代 ZGC' : bestJava?.capabilities.zgc ? 'ZGC' : 'G1GC'}</strong></div>
            <div><span>CDS</span><strong>{bestJava?.capabilities.autoCreateSharedArchive ? 'AutoCDS' : bestJava?.capabilities.cdsDynamic ? 'AppCDS' : '—'}</strong></div>
          </div>
          <button class="btn small" type="button" onclick={() => onNavigate('settings')}>系统设置</button>
        {:else}
          <div class="skeleton-block">正在读取系统信息</div>
        {/if}
      </section>
    {:else}
      <section class="launch-card empty">
        <div>
          <span class="section-label">当前实例</span>
          <h2>暂无实例</h2>
          <p>安装 Minecraft 版本后即可启动。</p>
        </div>
        <div class="launch-actions">
          <button class="btn primary large" type="button" onclick={() => onNavigate('instances')}>安装版本</button>
          <button class="btn large" type="button" onclick={() => onNavigate('market')}>浏览资源</button>
        </div>
      </section>
    {/if}
  </div>
</div>
