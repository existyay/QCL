<script lang="ts">
  import type { ActiveLaunchInfo, LaunchExitEvent } from '@qcl/service';
  import type { LogEntry } from '../lib/types';
  import { fmtDuration, fmtMb } from '../lib/format';

  interface Props {
    logs: LogEntry[];
    running: ActiveLaunchInfo | null;
    lastExit: LaunchExitEvent | null;
    onClear: () => void;
    onStop: () => void;
  }

  let { logs, running, lastExit, onClear, onStop }: Props = $props();

  let viewport: HTMLPreElement | null = $state(null);

  $effect(() => {
    const count = logs.length;
    if (count >= 0 && viewport) viewport.scrollTop = viewport.scrollHeight;
  });
</script>

<section class="panel log-panel">
  <div class="panel-head">
    <div class="panel-title">
      <span class="dot-icon"></span>
      控制台
      {#if running}
        <span class="chip lime">运行中</span>
      {:else if lastExit}
        <span class="chip">上次退出 {lastExit.code ?? 'null'}</span>
      {/if}
    </div>
    <div class="panel-actions">
      {#if running}
        <span class="muted">{fmtMb(running.heapMb)} · {running.gcKind.toUpperCase()} · PID {running.pid ?? '?'}</span>
        <button class="btn tiny danger" type="button" onclick={onStop}>停止</button>
      {:else if lastExit}
        <span class="muted">用时 {fmtDuration(lastExit.durationMs)}</span>
      {:else}
        <span class="muted">启动后输出日志</span>
      {/if}
      <button class="btn tiny ghost" type="button" onclick={onClear}>清空</button>
    </div>
  </div>
  <pre class="log-view" bind:this={viewport}>
    {#if logs.length === 0}
      <span class="log-empty">等待启动</span>
    {:else}
      {#each logs as entry (entry.id)}<span class={`log-${entry.stream}`}>{entry.text}</span>{/each}
    {/if}
  </pre>
</section>
