<script lang="ts">
  import type { Snippet } from 'svelte';
  import { X } from '@lucide/svelte';

  /**
   * A right-hand side drawer over the workspace (full screen on phone). Esc or the close button closes it; focus moves
   * into it on open and back to the opener on close.
   */
  let { open = $bindable(false), title, children }: { open?: boolean; title: string; children: Snippet } = $props();

  const id = `drawer-${Math.random().toString(36).slice(2, 9)}`;
  let panel = $state<HTMLElement>();
  let opener: HTMLElement | null = null;

  $effect(() => {
    if (!open || !panel) return;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.querySelector<HTMLElement>('button, input, select, textarea, [tabindex="0"]')?.focus();
    return () => opener?.focus();
  });

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      open = false;
    }
  }
</script>

{#if open}
  <div bind:this={panel} class="drawer pop" role="dialog" aria-labelledby={id} tabindex="-1" {onkeydown}>
    <header>
      <h2 {id}>{title}</h2>
      <button type="button" class="icon-btn" aria-label="Close" onclick={() => (open = false)}><X size={18} strokeWidth={1.75} /></button>
    </header>
    <div class="body">{@render children()}</div>
  </div>
{/if}

<style>
  .drawer {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    z-index: 60;
    display: flex;
    flex-direction: column;
    width: 400px;
    max-width: 100vw;
    border-radius: 0;
    border-top: 0;
    border-right: 0;
    border-bottom: 0;
    animation: enter var(--t) var(--ease) both;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s3);
    padding: var(--s5) var(--s4) var(--s3) var(--s5);
  }
  h2 {
    font-size: var(--fs-20);
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 var(--s5) var(--s5);
  }
  @media (max-width: 759px) {
    .drawer {
      width: 100vw;
    }
  }
</style>
