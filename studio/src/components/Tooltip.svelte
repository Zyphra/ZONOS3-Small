<script lang="ts">
  import type { Snippet } from 'svelte';

  /** Wraps a control; shows `text` above it on hover or keyboard focus, linked with aria-describedby. */
  let { text, children }: { text: string; children: Snippet } = $props();

  const id = `tt-${Math.random().toString(36).slice(2, 9)}`;
  let shown = $state(false);
</script>

<span
  class="tt"
  aria-describedby={text ? id : undefined}
  role="presentation"
  onpointerenter={() => (shown = true)}
  onpointerleave={() => (shown = false)}
  onfocusin={() => (shown = true)}
  onfocusout={() => (shown = false)}
>
  {@render children()}
  {#if text}
    <span {id} role="tooltip" class="bubble" class:shown>{text}</span>
  {/if}
</span>

<style>
  .tt {
    position: relative;
    display: inline-flex;
  }
  .bubble {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 50%;
    transform: translateX(-50%);
    z-index: 70;
    width: max-content;
    max-width: 260px;
    padding: 4px 8px;
    border-radius: var(--r-xs);
    background: var(--inv);
    color: var(--inv-text);
    font-size: var(--fs-12);
    line-height: 1.4;
    pointer-events: none;
    opacity: 0;
    visibility: hidden;
    transition: opacity var(--t-fast) var(--ease);
  }
  .bubble.shown {
    opacity: 1;
    visibility: visible;
  }
</style>
