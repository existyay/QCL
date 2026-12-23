<script lang="ts">
  import type { MarketProject, MarketSearchHit, MarketSort, MarketVersion } from '@qcl/market';
  import type { InstanceSummary, ResourceInstallResult } from '@qcl/service';
  import { fmtCount, fmtMb, errorMessage } from '../lib/format';
  import type { ResourceTab } from '../lib/types';

  interface Props {
    selected: InstanceSummary | null;
    onNotice: (message: string) => void;
    onError: (message: string) => void;
    onRefreshInstances: () => Promise<void>;
  }

  let { selected, onNotice, onError, onRefreshInstances }: Props = $props();

  const tabs: Array<{ id: ResourceTab; label: string }> = [
    { id: 'mod', label: 'Mods' },
    { id: 'resourcepack', label: '资源包' },
    { id: 'shader', label: '光影' },
  ];

  const limit = 18;
  let resourceTab = $state<ResourceTab>('mod');
  let query = $state('');
  let sort = $state<MarketSort>('downloads');
  let hits = $state<MarketSearchHit[]>([]);
  let totalHits = $state(0);
  let page = $state(1);
  let loading = $state(false);
  let listError = $state('');
  let selectedHit = $state<MarketSearchHit | null>(null);
  let project = $state<MarketProject | null>(null);
  let versions = $state<MarketVersion[]>([]);
  let chosenVersion = $state('');
  let detailLoading = $state(false);
  let installing = $state(false);
  let installResult = $state<ResourceInstallResult | null>(null);
  let installError = $state('');

  const totalPages = $derived(Math.max(1, Math.ceil(totalHits / limit)));
  const chosenVersionData = $derived(versions.find((version) => version.id === chosenVersion) ?? versions[0] ?? null);
  const requiredDeps = $derived(chosenVersionData?.dependencies.filter((dep) => dep.dependencyType === 'required') ?? []);
  const instanceContext = $derived(
    selected ? `${selected.minecraftVersion ?? 'MC'} · ${selected.loader}${selected.loaderVersion ? ` ${selected.loaderVersion}` : ''}` : '全部版本',
  );

  async function runSearch(reset = true): Promise<void> {
    if (reset) page = 1;
    loading = true;
    listError = '';
    try {
      const result = await window.qcl.marketSearch({
        query,
        type: resourceTab,
        ...(selected ? { instanceId: selected.id } : {}),
        limit,
        offset: (page - 1) * limit,
        sort,
      });
      hits = result.hits;
      totalHits = result.totalHits;
    } catch (err) {
      listError = errorMessage(err);
      hits = [];
      totalHits = 0;
    } finally {
      loading = false;
    }
  }

  async function openProject(hit: MarketSearchHit): Promise<void> {
    selectedHit = hit;
    project = null;
    versions = [];
    chosenVersion = '';
    installResult = null;
    installError = '';
    detailLoading = true;
    try {
      const [projectData, versionList] = await Promise.all([
        window.qcl.marketProject(hit.projectId),
        window.qcl.marketVersions(hit.projectId, selected?.id, hit.projectType),
      ]);
      project = projectData;
      versions = versionList;
      chosenVersion = versionList[0]?.id ?? '';
    } catch (err) {
      installError = errorMessage(err);
    } finally {
      detailLoading = false;
    }
  }

  async function installCurrent(): Promise<void> {
    if (!project) return;
    if (!selected) {
      onError('请先选择实例');
      return;
    }
    installing = true;
    installResult = null;
    installError = '';
    try {
      const result = await window.qcl.marketInstall({
        projectId: project.id,
        instanceId: selected.id,
        ...(chosenVersion ? { versionId: chosenVersion } : {}),
      });
      installResult = result;
      onNotice(`已安装 ${result.installed.length} 个文件`);
      await onRefreshInstances();
    } catch (err) {
      installError = errorMessage(err);
    } finally {
      installing = false;
    }
  }

  function switchTab(tab: ResourceTab): void {
    if (resourceTab === tab) return;
    resourceTab = tab;
    selectedHit = null;
    project = null;
    installResult = null;
    void runSearch(true);
  }

  $effect(() => {
    void resourceTab;
    void selected?.id;
    void runSearch(true);
  });
</script>

<div class="market-layout">
  <div class="market-main">
    <section class="panel market-toolbar">
      <div class="market-tabs" role="tablist">
        {#each tabs as tab (tab.id)}
          <button type="button" role="tab" aria-selected={resourceTab === tab.id} class:active={resourceTab === tab.id} onclick={() => switchTab(tab.id)}>
            {tab.label}
          </button>
        {/each}
      </div>

      <form
        class="search-row"
        onsubmit={(event) => {
          event.preventDefault();
          void runSearch(true);
        }}
      >
        <div class="search-box">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="m16 16 4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>
          <input bind:value={query} placeholder={`搜索 ${tabs.find((tab) => tab.id === resourceTab)?.label ?? ''}`} spellcheck={false} />
        </div>
        <select bind:value={sort} onchange={() => void runSearch(true)} aria-label="排序">
          <option value="downloads">下载量</option>
          <option value="relevance">相关度</option>
          <option value="follows">关注数</option>
          <option value="newest">最新</option>
          <option value="updated">最近更新</option>
        </select>
        <button class="btn primary" type="submit" disabled={loading}>{loading ? '搜索中' : '搜索'}</button>
      </form>

      <div class="context-row">
        <span class="muted">{instanceContext}</span>
        <span class="muted">{totalHits} 个结果</span>
      </div>
    </section>

    {#if listError}<div class="alert error">{listError}</div>{/if}

    <div class="market-grid">
      {#if loading && hits.length === 0}
        <div class="panel skeleton-block">正在加载</div>
      {:else if hits.length === 0}
        <div class="panel empty-panel"><h2>没有结果</h2><p>尝试其他关键词。</p></div>
      {:else}
        {#each hits as hit (hit.projectId)}
          <button class="market-card" class:selected={selectedHit?.projectId === hit.projectId} type="button" onclick={() => void openProject(hit)}>
            <div class="project-icon">
              <span>{hit.title.slice(0, 1).toUpperCase()}</span>
              {#if hit.iconUrl}<img src={hit.iconUrl} alt="" loading="lazy" onerror={(event) => ((event.currentTarget as HTMLImageElement).style.display = 'none')} />{/if}
            </div>
            <div class="market-card-body">
              <div class="project-title-row">
                <strong>{hit.title}</strong>
                <span class="muted">{fmtCount(hit.downloads)}</span>
              </div>
              <p>{hit.description}</p>
            </div>
          </button>
        {/each}
      {/if}
    </div>

    {#if totalHits > limit}
      <div class="pager">
        <button class="btn small" type="button" disabled={page <= 1 || loading} onclick={() => { page -= 1; void runSearch(false); }}>上一页</button>
        <span class="muted">{page} / {totalPages}</span>
        <button class="btn small" type="button" disabled={page >= totalPages || loading} onclick={() => { page += 1; void runSearch(false); }}>下一页</button>
      </div>
    {/if}
  </div>

  <aside class="panel project-detail">
    {#if !selectedHit}
      <div class="detail-placeholder">
        <h3>选择项目</h3>
        <p>查看版本、依赖并安装到当前实例。</p>
      </div>
    {:else}
      <div class="project-detail-head">
        <div class="project-icon large">
          <span>{selectedHit.title.slice(0, 1).toUpperCase()}</span>
          {#if selectedHit.iconUrl}<img src={selectedHit.iconUrl} alt="" onerror={(event) => ((event.currentTarget as HTMLImageElement).style.display = 'none')} />{/if}
        </div>
        <div>
          <h3>{selectedHit.title}</h3>
          <span class="muted">{fmtCount(selectedHit.downloads)} 次下载</span>
        </div>
      </div>

      {#if detailLoading}
        <div class="skeleton-block">正在加载</div>
      {:else if project}
        <p class="project-desc">{project.description}</p>

        {#if versions.length === 0}
          <div class="alert warn">当前实例没有可用版本</div>
        {:else}
          <label class="field">
            <span>版本</span>
            <select bind:value={chosenVersion}>
              {#each versions.slice(0, 40) as version (version.id)}
                <option value={version.id}>{version.versionNumber}{version.gameVersions.length ? ` · ${version.gameVersions.slice(0, 3).join('/')}` : ''}</option>
              {/each}
            </select>
          </label>
          {#if chosenVersionData}
            <div class="version-facts">
              <div><span>文件</span><strong>{chosenVersionData.files.find((file) => file.primary)?.filename ?? chosenVersionData.files[0]?.filename ?? '—'}</strong></div>
              <div><span>体积</span><strong>{chosenVersionData.files[0] ? fmtMb(chosenVersionData.files[0].size / 1024 / 1024) : '—'}</strong></div>
              <div><span>必需依赖</span><strong>{requiredDeps.length}</strong></div>
            </div>
          {/if}
          <button class="btn primary full" type="button" onclick={() => void installCurrent()} disabled={installing || !selected}>
            {installing ? '安装中' : selected ? `安装到 ${selected.id}` : '请选择实例'}
          </button>
        {/if}
      {/if}

      {#if installResult}
        <div class="install-result">
          <strong>{installResult.installed.length} 个文件</strong>
          {#each installResult.installed as item, index (index)}
            <div class="install-item">
              <span class:dep={item.dependency}>{item.dependency ? '依赖' : '主文件'}</span>
              <code>{item.filename}</code>
            </div>
          {/each}
          {#each installResult.warnings as warning, index (index)}<div class="alert warn">{warning}</div>{/each}
        </div>
      {/if}
      {#if installError}<div class="alert error">{installError}</div>{/if}
    {/if}
  </aside>
</div>
