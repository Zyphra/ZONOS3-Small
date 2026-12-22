<script lang="ts">
  import { CircleAlert, CircleCheck, Info, X } from '@lucide/svelte';
  import { dismiss, toasts } from '../lib/toasts.svelte';
</script>

<div class="toasts" role="status" aria-live="polite">
  {#each toasts.list as t (t.id)}
    <div class="toast enter" class:bad={t.kind === 'bad'}>
      {#if t.kind === 'bad'}
        <CircleAlert size={16} strokeWidth={1.75} />
      {:else if t.kind === 'ok'}
        <CircleCheck size={16} strokeWidth={1.75} />
      {:else}
        <Info size={16} strokeWidth={1.75} />
      {/if}
      <span class="text">{t.text}</span>
      {#if t.action}
        {@const action = t.action}
        <button
          type="button"
          class="btn sm act"
          onclick={() => {
            action.run();
            dismiss(t.id);
          }}>{action.label}</button
        >
      {/if}
      <button type="button" class="icon-btn sm" aria-label="Dismiss" onclick={() => dismiss(t.id)}><X size={14} /></button>
    </div>
  {/each}
</div>

<style>
  .toasts {
    position: fixed;
    left: 50%;
    bottom: calc(var(--transport-h) + 16px);
    transform: translateX(-50%);
    z-index: 80;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s2);
    pointer-events: none;
    width: min(560px, calc(100vw - 24px));
  }
  .toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: var(--s2);
    padding: 6px 6px 6px var(--s4);
    border-radius: var(--r-pill);
    background: var(--inv);
    color: var(--inv-text);
    box-shadow: var(--shadow-pop);
    max-width: 100%;
  }
  .toast.bad :global(svg:first-child) {
    color: var(--bad);
  }
  .text {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-14);
  }
  .act {
    border-color: color-mix(in srgb, var(--inv-text) 40%, transparent);
    color: var(--inv-text);
  }
  .act:hover {
    background: color-mix(in srgb, var(--inv-text) 10%, transparent) !important;
  }
  .icon-btn {
    color: var(--inv-text);
  }
  .icon-btn:hover {
    background: color-mix(in srgb, var(--inv-text) 10%, transparent);
    color: var(--inv-text);
  }
  @media (max-width: 759px) {
    .toasts {
      bottom: calc(48px + 56px + 16px + env(safe-area-inset-bottom));
    }
  }
</style>
