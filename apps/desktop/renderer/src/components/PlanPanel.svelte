<script lang="ts">
  import type { LaunchPreview } from '@qcl/service';
  import { gcName, fmtMb, PACK_LABELS, ALLOCATION_LABELS } from '../lib/format';

  interface Props {
    preview: LaunchPreview | null;
    busy: string | null;
    onPreview: () => void;
  }

  let { preview, busy, onPreview }: Props = $props();

  const usedMb = $derived(
    preview ? preview.plan.heapMb + preview.plan.memory.directMemoryMb + preview.plan.memory.metaspaceMb + preview.plan.memory.codeCacheMb : 0,
  );
  const usedPercent = $derived(
    preview ? Math.min(100, (usedMb / Math.max(1, preview.plan.memory.availableRamMb)) * 100) : 0,
  );
</script>

<section class="panel plan-panel">
  <div class="panel-head">
    <div class="panel-title"><span class="dot-icon"></span>启动计划</div>
    {#if preview}<span class="muted tiny">Java {preview.java.major} · {preview.java.vendor}</span>{/if}
  </div>

  {#if !preview}
    <div class="plan-empty">
      <div class="plan-orbit" aria-hidden="true"><span></span></div>
      <h3>暂无预演</h3>
      <p>生成预演以查看堆、GC 与完整参数。</p>
      <button class="btn primary" type="button" onclick={onPreview} disabled={busy !== null}>
        {busy === 'preview' ? '计算中…' : '生成启动计划'}
      </button>
    </div>
  {:else}
    <div class="plan-body">
      <div class="metric-grid">
        <div class="metric">
          <span>堆上限</span>
          <strong>{fmtMb(preview.plan.heapMb)}</strong>
          <small>Xms {fmtMb(preview.plan.memory.minHeapMb)} · {ALLOCATION_LABELS[preview.plan.memory.mode] ?? preview.plan.memory.mode}</small>
        </div>
        <div class="metric">
          <span>GC</span>
          <strong>{gcName(preview.plan.gcKind)}</strong>
          <small>{preview.plan.gc.auto ? '自动' : '手动'}</small>
        </div>
        <div class="metric">
          <span>整合包</span>
          <strong>{PACK_LABELS[preview.plan.packClass] ?? preview.plan.packClass}</strong>
          <small>{preview.plan.modCount} mods · {preview.loader}</small>
        </div>
        <div class="metric">
          <span>非堆预算</span>
          <strong>{fmtMb(usedMb - preview.plan.heapMb)}</strong>
          <small>直接内存 {fmtMb(preview.plan.memory.directMemoryMb)}</small>
        </div>
      </div>

      <div class="memory-block">
        <div class="split-meta">
          <span>预计占用</span>
          <span>{fmtMb(usedMb)} / {fmtMb(preview.plan.memory.availableRamMb)} 可用</span>
        </div>
        <div class="meter big"><div class="meter-fill warm" style={`width:${usedPercent}%`}></div></div>
        <div class="muted tiny">
          期望 {fmtMb(preview.plan.memory.desiredHeapMb)} · 安全上限 {fmtMb(preview.plan.memory.capMb)} · 分配后剩余 {fmtMb(preview.plan.memory.availableAfterHeapMb)}
        </div>
      </div>

      {#if preview.warnings.length > 0}
        <div class="warnings">
          {#each preview.warnings as warning, index (index)}
            <div class="warning"><span>!</span>{warning}</div>
          {/each}
        </div>
      {/if}

      <details class="details">
        <summary>参数说明 <span class="muted">{preview.plan.rationale.length}</span></summary>
        <div class="rationale-list">
          {#each preview.plan.rationale as item, index (index)}
            <div class="rationale">
              <span class={`chip tiny cat-${item.category}`}>{item.category}</span>
              {#if item.flag}<code>{item.flag}</code>{/if}
              <span>{item.reason}</span>
            </div>
          {/each}
        </div>
      </details>

      <details class="details">
        <summary>完整命令行 <span class="muted tiny">{preview.args.length} 个参数，令牌已脱敏</span></summary>
        <pre class="command-line">{preview.commandLine}</pre>
      </details>

      <div class="muted tiny cds-line">CDS · {preview.cdsArchiveFile} · {preview.cdsArchiveExists ? '已存在' : '首次启动生成'}</div>
      <button class="btn ghost full" type="button" onclick={onPreview} disabled={busy !== null}>重新生成</button>
    </div>
  {/if}
</section>
