<script lang="ts">
  import { Activity as ActivityIcon } from '@lucide/svelte';
  import { cancelAll, cancelJob, jobs } from '../lib/jobs.svelte';
  import Popover from './Popover.svelte';

  /** Running + queued model requests: a badge on the rail, a popover with Stop per job and Stop all. */
  let { compact = false, placement = 'right-start' }: { compact?: boolean; placement?: 'right-start' | 'top-start' } = $props();

  let open = $state(false);
  let btn = $state<HTMLButtonElement>();
  let now = $state(Date.now());

  $effect(() => {
    if (!open) return;
    const t = window.setInterval(() => (now = Date.now()), 250);
    return () => clearInterval(t);
  });

  const busy = $derived(jobs.busyCount);
  const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
</script>

<button
  bind:this={btn}
  type="button"
  class="act-btn"
  class:compact
  aria-label={`Activity: ${busy} running or queued`}
  aria-expanded={open}
  onclick={() => (open = !open)}
>
  <span class="icon"
    ><ActivityIcon size={18} strokeWidth={1.75} />{#if busy > 0}<span class="badge-n mono">{busy}</span>{/if}</span
  >
  {#if !compact}<span class="nav-label">Activity</span>{/if}
</button>

<Popover bind:open anchor={btn} {placement} width={360} label="Activity">
  <div class="pane">
    <div class="head">
      <strong>Activity</strong>
      <span class="faint small">{jobs.list.filter((j) => j.state === 'running').length} running · {jobs.list.filter((j) => j.state === 'queued').length} queued</span>
    </div>
    {#if jobs.list.length === 0}
      <p class="faint small empty">Nothing running.</p>
    {:else}
      <ul>
        {#each jobs.list as j (j.id)}
          <li>
            <span class="label">{j.label}</span>
            <span class="mono small faint">
              {#if j.state === 'queued'}Queued{:else if j.state === 'running'}{(((now - (j.startedAt ?? now)) / 1000)).toFixed(1)} s{:else}{j.state === 'done' ? 'Done' : j.state === 'error' ? 'Failed' : 'Stopped'}{/if}
            </span>
            {#if j.state === 'queued' || j.state === 'running'}
              <button type="button" class="btn sm" onclick={() => cancelJob(j.id)}>Stop</button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    <div class="foot">
      <span class="faint small"><span class="kbd">{mod}.</span> stops all</span>
      <button type="button" class="btn sm" disabled={busy === 0} onclick={cancelAll}>Stop all</button>
    </div>
  </div>
</Popover>

<style>
  .act-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    border: 0;
    background: transparent;
    color: var(--text-2);
    padding: 6px 0;
    border-radius: var(--r-sm);
    width: 100%;
  }
  .act-btn:hover {
    color: var(--text);
    background: var(--surface-2);
  }
  .act-btn.compact {
    width: auto;
    padding: 6px;
  }
  .icon {
    position: relative;
    display: inline-flex;
  }
  .badge-n {
    position: absolute;
    top: -6px;
    right: -10px;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border-radius: var(--r-pill);
    background: var(--inv);
    color: var(--inv-text);
    font-size: 10px;
    line-height: 16px;
    text-align: center;
  }
  .nav-label {
    font-size: 11px;
  }
  .pane {
    padding: var(--s3);
  }
  .head,
  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s2);
  }
  .foot {
    margin-top: var(--s3);
  }
  .empty {
    padding: var(--s3) 0;
  }
  ul {
    list-style: none;
    margin: var(--s2) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s1);
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 32px;
  }
  .label {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
