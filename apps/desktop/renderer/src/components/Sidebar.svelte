<script lang="ts">
  import type { ActiveLaunchInfo } from '@qcl/service';
  import type { Tab } from '../lib/types';

  interface Props {
    tab: Tab;
    running: ActiveLaunchInfo | null;
    onNavigate: (tab: Tab) => void;
  }

  let { tab, running, onNavigate }: Props = $props();

  const items: Array<{ id: Tab; label: string; icon: string }> = [
    { id: 'home', label: '首页', icon: 'home' },
    { id: 'instances', label: '实例', icon: 'layers' },
    { id: 'market', label: '资源', icon: 'compass' },
    { id: 'settings', label: '设置', icon: 'sliders' },
  ];
</script>

<aside class="sidebar">
  <button class="brand" type="button" onclick={() => onNavigate('home')} aria-label="QCL 首页">
    <span class="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M13.5 2 5 13.2h5.2L9.4 22 19 9.9h-5.4L13.5 2Z" fill="currentColor" />
      </svg>
    </span>
    <span class="brand-name">QCL</span>
  </button>

  <nav class="nav" aria-label="主导航">
    {#each items as item (item.id)}
      <button class:active={tab === item.id} class="nav-item" type="button" onclick={() => onNavigate(item.id)}>
        <span class="nav-icon" aria-hidden="true">
          {#if item.icon === 'home'}
            <svg viewBox="0 0 24 24"><path d="M4 10.5 12 3l8 7.5V21h-5.5v-6h-5v6H4V10.5Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
          {:else if item.icon === 'layers'}
            <svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
          {:else if item.icon === 'compass'}
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.6" /><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" /></svg>
          {:else}
            <svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10M8 4v6M16 14v6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg>
          {/if}
        </span>
        <span class="nav-label">{item.label}</span>
      </button>
    {/each}
  </nav>

  <div class="side-bottom">
    {#if running}
      <div class="side-running"><span class="live-dot"></span> 运行中</div>
    {/if}
    <div class="side-version">2.0.0</div>
  </div>
</aside>
