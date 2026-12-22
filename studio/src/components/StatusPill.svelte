<script lang="ts">
  import { CircleDashed, CircleDot, CirclePause, CircleX, LoaderCircle } from '@lucide/svelte';
  import { server, statusLabel } from '../lib/api/health.svelte';

  /** Server status with an icon and text (never color alone). `compact` shows one word under the icon (nav rail). */
  let { compact = false }: { compact?: boolean } = $props();

  const label = $derived(statusLabel());
  const short = $derived(
    { ready: 'Ready', loading: 'Loading', draining: 'Stopping', unreachable: 'Offline', unknown: 'Connecting' }[server.status],
  );
</script>

<div class="status" class:compact data-status={server.status} title={label} role="status" aria-label={`Server: ${label}`}>
  {#if server.status === 'ready'}
    <CircleDot size={compact ? 14 : 16} strokeWidth={2} />
  {:else if server.status === 'loading'}
    <span class="spin"><LoaderCircle size={compact ? 14 : 16} strokeWidth={2} /></span>
  {:else if server.status === 'draining'}
    <CirclePause size={compact ? 14 : 16} strokeWidth={2} />
  {:else if server.status === 'unreachable'}
    <CircleX size={compact ? 14 : 16} strokeWidth={2} />
  {:else}
    <CircleDashed size={compact ? 14 : 16} strokeWidth={2} />
  {/if}
  <span class="txt">{compact ? short : label}</span>
</div>

<style>
  .status {
    display: inline-flex;
    align-items: center;
    gap: var(--s2);
    color: var(--text-2);
    font-size: var(--fs-13);
  }
  .status[data-status='ready'] {
    color: var(--ok);
  }
  .status[data-status='loading'],
  .status[data-status='draining'] {
    color: var(--warn);
  }
  .status[data-status='unreachable'] {
    color: var(--bad);
  }
  .txt {
    color: var(--text-2);
  }
  .compact {
    flex-direction: column;
    gap: 2px;
    font-size: 11px;
  }
  .spin {
    display: inline-flex;
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .spin {
      animation: none;
    }
  }
</style>
