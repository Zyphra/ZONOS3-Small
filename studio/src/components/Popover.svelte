<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick } from 'svelte';

  /**
   * A fixed-position panel anchored to an element. Closes on Escape (focus returns to the anchor) and on a pointer
   * press outside both the panel and the anchor. Flips above the anchor when there is no room below.
   */
  let {
    open = $bindable(false),
    anchor,
    placement = 'bottom-start',
    width,
    label,
    role = 'dialog',
    class: klass = '',
    onclose,
    children,
  }: {
    open?: boolean;
    anchor: HTMLElement | null | undefined;
    placement?: 'bottom-start' | 'bottom-end' | 'right-start' | 'left-start' | 'top-start';
    width?: number;
    label?: string;
    role?: 'dialog' | 'menu' | 'listbox';
    class?: string;
    onclose?: () => void;
    children: Snippet;
  } = $props();

  let panel = $state<HTMLDivElement>();
  let pos = $state({ left: 0, top: 0 });

  function close() {
    open = false;
    onclose?.();
  }

  function place() {
    if (!anchor || !panel) return;
    const a = anchor.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = a.left;
    let top = a.bottom + 6;
    if (placement === 'bottom-end') left = a.right - p.width;
    if (placement === 'right-start') {
      left = a.right + 6;
      top = a.top;
    }
    if (placement === 'left-start') {
      left = a.left - p.width - 6;
      top = a.top;
    }
    if (placement === 'top-start') top = a.top - p.height - 6;
    if (top + p.height > vh - 8 && placement.startsWith('bottom')) top = Math.max(8, a.top - p.height - 6);
    if (top + p.height > vh - 8) top = Math.max(8, vh - 8 - p.height);
    if (left + p.width > vw - 8) left = Math.max(8, vw - 8 - p.width);
    if (left < 8) left = 8;
    pos = { left, top };
  }

  $effect(() => {
    if (!open) return;
    tick().then(place);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (panel?.contains(t) || anchor?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
      anchor?.focus();
    };
    const onMove = () => place();
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  });
</script>

{#if open}
  <div
    bind:this={panel}
    class="pop popover {klass}"
    {role}
    aria-label={label}
    style:left={`${pos.left}px`}
    style:top={`${pos.top}px`}
    style:width={width ? `${width}px` : undefined}
  >
    {@render children()}
  </div>
{/if}

<style>
  .popover {
    position: fixed;
    z-index: 60;
    max-height: calc(100dvh - 16px);
    overflow: auto;
    animation: enter var(--t) var(--ease) both;
  }
</style>
