<script lang="ts">
  import type { GameScreenshot } from '../../../shared/api';
  import { errorMessage, fmtDuration } from '../lib/format';

  interface Props {
    open: boolean;
    onClose: () => void;
    onChoose: (sourcePath: string) => Promise<void>;
  }

  let { open, onClose, onChoose }: Props = $props();

  let items = $state<GameScreenshot[]>([]);
  let loading = $state(false);
  let error = $state('');
  let choosing = $state(false);

  const labels: Record<GameScreenshot['source'], string> = {
    capture: '退出前画面',
    screenshots: '游戏截图',
    version: '版本截图',
  };

  async function load(): Promise<void> {
    loading = true;
    error = '';
    try {
      items = await window.qcl.listBackgroundScreenshots();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      loading = false;
    }
  }

  async function choose(item: GameScreenshot): Promise<void> {
    choosing = true;
    try {
      await onChoose(item.path);
      onClose();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      choosing = false;
    }
  }

  function age(ms: number): string {
    return fmtDuration(Math.max(0, Date.now() - ms));
  }

  $effect(() => {
    if (open) void load();
  });
</script>

{#if open}
  <div class="dialog-backdrop" role="presentation" onclick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div class="dialog screenshot-dialog" role="dialog" aria-modal="true" aria-label="选择游戏截图">
      <header class="dialog-head">
        <h2>游戏截图</h2>
        <button class="icon-btn" type="button" onclick={onClose} aria-label="关闭">×</button>
      </header>

      <div class="dialog-tools">
        <span class="muted">来自游戏截图目录与退出前自动保存的画面</span>
        <button class="btn small" type="button" onclick={() => void load()} disabled={loading}>刷新</button>
      </div>

      {#if error}<div class="alert error">{error}</div>{/if}

      <div class="screenshot-list">
        {#if loading && items.length === 0}
          <div class="skeleton-block">正在读取</div>
        {:else if items.length === 0}
          <div class="empty-inline">暂无截图。游戏内按 F2 截图，游戏退出时会自动保存最后画面。</div>
        {:else}
          {#each items as item (item.path)}
            <button class="screenshot-item" type="button" onclick={() => void choose(item)} disabled={choosing}>
              <img src={item.url} alt="" loading="lazy" />
              <span class="screenshot-meta">
                <strong>{labels[item.source]}</strong>
                <span>{item.name}</span>
                <small>{age(item.modifiedAt)}前</small>
              </span>
            </button>
          {/each}
        {/if}
      </div>

      <footer class="dialog-foot">
        <span class="muted">选择后会复制到 QCL 数据目录</span>
        <button class="btn ghost" type="button" onclick={onClose}>关闭</button>
      </footer>
    </div>
  </div>
{/if}
