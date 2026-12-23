<script lang="ts">
  import type { MinecraftVersionSummary } from '@qcl/service';
  import type { InstallProgress } from '@qcl/core';
  import { errorMessage, STAGE_LABELS } from '../lib/format';

  interface Props {
    open: boolean;
    busy: string | null;
    installProgress: InstallProgress | null;
    onClose: () => void;
    onInstall: (versionId: string) => Promise<void>;
  }

  let { open, busy, installProgress, onClose, onInstall }: Props = $props();

  let versions = $state<MinecraftVersionSummary[]>([]);
  let loading = $state(false);
  let error = $state('');
  let filter = $state<'release' | 'all'>('release');
  let query = $state('');

  const filtered = $derived(
    versions
      .filter((version) => (filter === 'all' || version.type === 'release') && version.id.toLowerCase().includes(query.trim().toLowerCase()))
      .slice(0, 80),
  );
  const installPercent = $derived(
    installProgress && installProgress.total > 0 ? Math.round((installProgress.completed / installProgress.total) * 100) : 0,
  );

  async function load(): Promise<void> {
    if (versions.length > 0 || loading) return;
    loading = true;
    error = '';
    try {
      versions = await window.qcl.minecraftVersions();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    if (open) void load();
  });
</script>

{#if open}
  <div class="dialog-backdrop" role="presentation" onclick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div class="dialog" role="dialog" aria-modal="true" aria-label="安装 Minecraft 版本">
      <header class="dialog-head">
        <h2>安装版本</h2>
        <button class="icon-btn" type="button" onclick={onClose} aria-label="关闭">×</button>
      </header>

      <div class="dialog-tools">
        <input bind:value={query} placeholder="搜索版本号" spellcheck={false} />
        <select bind:value={filter} aria-label="版本类型">
          <option value="release">正式版</option>
          <option value="all">全部</option>
        </select>
      </div>

      {#if error}<div class="alert error">{error}</div>{/if}
      {#if installProgress && busy === 'install'}
        <div class="dialog-progress">
          <div class="split-meta"><span>{STAGE_LABELS[installProgress.stage] ?? installProgress.stage}</span><span>{installPercent}%</span></div>
          <div class="meter thin"><div class="meter-fill" style={`width:${installPercent}%`}></div></div>
        </div>
      {/if}

      <div class="version-list">
        {#if loading}
          <div class="skeleton-block">正在读取版本清单</div>
        {:else}
          {#each filtered as version (version.id)}
            <div class="version-row">
              <div class="version-main">
                <strong>{version.id}</strong>
                <span class="muted">{version.releaseTime?.slice(0, 10) ?? ''}</span>
              </div>
              <button class="btn small" type="button" onclick={() => void onInstall(version.id)} disabled={busy === 'install'}>
                {busy === 'install' ? '安装中' : '安装'}
              </button>
            </div>
          {/each}
          {#if filtered.length === 0}<div class="empty-inline">没有匹配的版本</div>{/if}
        {/if}
      </div>

      <footer class="dialog-foot">
        <span class="muted">安装完成后自动出现在实例列表</span>
        <button class="btn ghost" type="button" onclick={onClose}>关闭</button>
      </footer>
    </div>
  </div>
{/if}
