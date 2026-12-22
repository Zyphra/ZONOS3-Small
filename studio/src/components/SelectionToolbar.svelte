<script lang="ts">
  import { instrumentsFor, invoke, type InstrumentId } from '../lib/instruments';
  import { focused, type Material } from '../lib/material.svelte';
  import { results } from '../lib/results.svelte';

  /**
   * The text instruments for a selection inside `[data-material="text"]` (mounted once by App): 8 px above the
   * selection, or at the top-right corner of a textarea/input selection. Esc hides it. It also makes the selection
   * the palette's focused material.
   */
  interface Shown {
    material: Material;
    /** Viewport px of the reference edge. */
    x: number;
    y: number;
    /** Right-align to `x` (textarea corner) instead of left. */
    right: boolean;
    /** Below `y` instead of above (no room above). */
    below: boolean;
  }

  const ROOM = 52;
  let shown = $state<Shown | null>(null);
  let bar = $state<HTMLDivElement>();

  const items = $derived(shown ? instrumentsFor('text', shown.material) : []);

  function sourceOf(c: HTMLElement): Extract<Material, { kind: 'text' }>['source'] {
    const { clipId, noteId, docId } = c.dataset;
    return clipId || noteId || docId ? { clipId, noteId, docId } : undefined;
  }

  function show(text: string, container: HTMLElement, rect: DOMRect, corner: boolean) {
    const material: Material = { kind: 'text', text, source: sourceOf(container) };
    const below = rect.top < ROOM;
    shown = { material, x: corner ? rect.right : rect.left, y: below ? (corner ? rect.top : rect.bottom) + 8 : rect.top - 8, right: corner, below };
    focused.material = material;
    focused.label = 'Selection';
  }

  function update() {
    const active = document.activeElement;
    // Using the toolbar or an instrument popover keeps the toolbar where it is.
    if (active && (bar?.contains(active) || active.closest('.popover, dialog'))) return;
    if (results.asking) return;
    if (active instanceof HTMLTextAreaElement || (active instanceof HTMLInputElement && active.type === 'text')) {
      const c = active.closest<HTMLElement>('[data-material="text"]');
      const a = active.selectionStart ?? 0;
      const b = active.selectionEnd ?? 0;
      const text = active.value.slice(a, b).trim();
      if (c && text) show(text, c, active.getBoundingClientRect(), true);
      else shown = null;
      return;
    }
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      shown = null;
      return;
    }
    const node = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
    const c = node?.closest<HTMLElement>('[data-material="text"]');
    const text = sel.toString().trim();
    if (!c || !text || !sel.focusNode || !c.contains(sel.focusNode)) {
      shown = null;
      return;
    }
    show(text, c, sel.getRangeAt(0).getBoundingClientRect(), false);
  }

  function onkey(e: KeyboardEvent) {
    if (e.key === 'Escape' && shown && !results.asking) shown = null;
  }

  function run(e: MouseEvent, id: InstrumentId) {
    if (shown) void invoke(id, shown.material, e.currentTarget as HTMLElement);
  }

  $effect(() => {
    const reposition = () => shown && update();
    document.addEventListener('selectionchange', update);
    document.addEventListener('select', update, true);
    document.addEventListener('keydown', onkey);
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('select', update, true);
      document.removeEventListener('keydown', onkey);
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
    };
  });
</script>

{#if shown}
  <div
    bind:this={bar}
    class="toolbar pop"
    role="toolbar"
    aria-label="Selected text"
    tabindex="-1"
    style:left={`${shown.x}px`}
    style:top={`${shown.y}px`}
    style:transform={`translate(${shown.right ? '-100%' : '0'}, ${shown.below ? '0' : '-100%'})`}
    onmousedown={(e) => e.preventDefault()}
  >
    {#each items as inst (inst.id)}
      <button type="button" class="btn sm btn-ghost" onclick={(e) => run(e, inst.id)}>
        <span class="icon" style:color={inst.hue}><inst.icon size={16} strokeWidth={1.75} /></span>
        {inst.label}
      </button>
    {/each}
  </div>
{/if}

<style>
  .toolbar {
    position: fixed;
    z-index: 58;
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    max-width: min(760px, calc(100vw - 16px));
    padding: var(--s1);
    border-radius: var(--r-pill);
    animation: enter var(--t-fast) var(--ease) both;
  }
  .icon {
    display: inline-flex;
  }
</style>
