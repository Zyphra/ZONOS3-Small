<script lang="ts" module>
  import type { ClipKind } from '../lib/store/types';

  export type ShelfFilter = 'all' | 'speech' | 'recordings' | 'uploads' | 'sounds' | 'conversations';

  /** Recent view filter chips and the clip kinds each keeps (null: all). */
  export const SHELF_FILTERS: { value: ShelfFilter; label: string; kinds: ClipKind[] | null }[] = [
    { value: 'all', label: 'All', kinds: null },
    { value: 'speech', label: 'Speech', kinds: ['speech', 'dialogue'] },
    { value: 'recordings', label: 'Recordings', kinds: ['recording'] },
    { value: 'uploads', label: 'Uploads', kinds: ['upload'] },
    { value: 'sounds', label: 'Sounds', kinds: ['sound', 'continuation', 'stitch'] },
    { value: 'conversations', label: 'Conversations', kinds: ['turn'] },
  ];

  /** Lists longer than this are windowed. */
  export const VIRTUAL_AFTER = 200;
</script>

<script lang="ts">
  import { Download, PanelRightClose, Trash2, X } from '@lucide/svelte';
  import { download } from '../lib/audio/files';
  import { reportError } from '../lib/errors';
  import { media } from '../lib/media.svelte';
  import { clips, softDelete } from '../lib/store/clips.svelte';
  import { prefs } from '../lib/store/prefs.svelte';
  import { exportLibrary } from '../lib/store/zip';
  import ClipCard, { CARD_H, CARD_H_PHONE, clipMatches } from './ClipCard.svelte';
  import LineageTree from './LineageTree.svelte';
  import Segmented from './Segmented.svelte';

  /**
   * The clip shelf: search, Recent | Lineage, filter chips, newest-first cards (windowed past 200), and
   * multi-select (Shift/Ctrl-click) with Export zip and Delete. `full` is the phone page (#/shelf): no header.
   */
  let { full = false, onclose }: { full?: boolean; onclose?: () => void } = $props();

  const GAP = 8;
  const ROW = $derived((media.phone ? CARD_H_PHONE : CARD_H) + GAP);

  let query = $state('');
  let filter = $state<ShelfFilter>('all');
  let selected = $state<string[]>([]);
  let anchorId: string | null = null;
  /** How far the list's top has scrolled above its scroller's top, and the scroller's height. */
  let scrollTop = $state(0);
  let viewH = $state(800);
  let scrollBox = $state<HTMLDivElement>();
  let listBox = $state<HTMLDivElement>();

  // The scroller is the shelf's own list, or the page (#main) on the full-screen phone shelf.
  $effect(() => {
    const sc = full ? document.getElementById('main') : scrollBox;
    if (!sc) return;
    const measure = () => {
      viewH = sc.clientHeight;
      scrollTop = listBox ? Math.max(0, sc.getBoundingClientRect().top - listBox.getBoundingClientRect().top) : 0;
    };
    measure();
    sc.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      sc.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  });
  let tick = $state(Date.now());

  $effect(() => {
    const t = window.setInterval(() => (tick = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  const kinds = $derived(SHELF_FILTERS.find((f) => f.value === filter)?.kinds ?? null);
  const items = $derived(clips.list.filter((c) => (!kinds || kinds.includes(c.kind)) && clipMatches(c, query)));
  const live = $derived(selected.filter((id) => clips.list.some((c) => c.id === id)));

  const virtual = $derived(items.length > VIRTUAL_AFTER);
  const start = $derived(virtual ? Math.max(0, Math.floor(scrollTop / ROW) - 5) : 0);
  const end = $derived(virtual ? Math.min(items.length, Math.ceil((scrollTop + viewH) / ROW) + 5) : items.length);
  const shown = $derived(items.slice(start, end));

  function select(id: string, mode: 'single' | 'toggle' | 'range') {
    if (mode === 'single') selected = [id];
    else if (mode === 'toggle') selected = live.includes(id) ? live.filter((x) => x !== id) : [...live, id];
    else {
      const a = items.findIndex((c) => c.id === (anchorId ?? id));
      const b = items.findIndex((c) => c.id === id);
      const [lo, hi] = a < 0 ? [b, b] : [Math.min(a, b), Math.max(a, b)];
      selected = [...new Set([...live, ...items.slice(lo, hi + 1).map((c) => c.id)])];
      return;
    }
    anchorId = id;
  }

  function exportSelected() {
    exportLibrary(live)
      .then((blob) => download(blob, 'zonos3-studio.zip', 'application/zip'))
      .catch((e) => reportError(e));
  }

  function deleteSelected() {
    softDelete(live);
    selected = [];
  }
</script>

<div class="shelf" class:full>
  {#if !full}
    <header class="head">
      <h2>Shelf</h2>
      <span class="badge" aria-label={`${clips.list.length} clips`}>{clips.list.length}</span>
      <span class="grow"></span>
      {#if onclose}
        <button type="button" class="icon-btn sm" aria-label="Hide shelf" title="Hide shelf (\)" onclick={onclose}>
          <PanelRightClose size={18} strokeWidth={1.75} />
        </button>
      {/if}
    </header>
  {/if}

  <div class="controls">
    <input type="search" class="input" placeholder="Search clips, transcripts, prompts" aria-label="Search the shelf" bind:value={query} />
    <Segmented
      label="Shelf view"
      options={[
        { value: 'recent', label: 'Recent' },
        { value: 'lineage', label: 'Lineage' },
      ]}
      bind:value={prefs.shelfView}
    />
    {#if prefs.shelfView === 'recent'}
      <div class="chips" role="group" aria-label="Filter by kind">
        {#each SHELF_FILTERS as f (f.value)}
          <button type="button" class="chip" aria-pressed={filter === f.value} onclick={() => (filter = f.value)}>{f.label}</button>
        {/each}
      </div>
    {/if}
  </div>

  {#if live.length > 1}
    <div class="selbar" role="toolbar" aria-label="Selected clips">
      <span class="small"><span class="mono">{live.length}</span> selected</span>
      <span class="grow"></span>
      <button type="button" class="btn sm" onclick={exportSelected}><Download size={14} strokeWidth={1.75} />Export zip</button>
      <button type="button" class="btn sm btn-danger" onclick={deleteSelected}><Trash2 size={14} strokeWidth={1.75} />Delete</button>
      <button type="button" class="icon-btn sm" aria-label="Clear selection" onclick={() => (selected = [])}><X size={16} strokeWidth={1.75} /></button>
    </div>
  {/if}

  <div class="scroll" bind:this={scrollBox}>
    {#if clips.loaded && clips.list.length === 0}
      <p class="empty muted">Nothing here yet. Recordings, uploads and everything you generate land here.</p>
    {:else if prefs.shelfView === 'lineage'}
      <LineageTree {query} now={tick} />
    {:else if items.length === 0 && clips.loaded}
      <p class="empty faint small">No clips match{query.trim() ? ` “${query.trim()}”` : ' this filter'}.</p>
    {:else}
      <div
        class="list"
        bind:this={listBox}
        role="listbox"
        aria-label="Clips, newest first"
        aria-multiselectable="true"
        tabindex="-1"
        style:padding-top={`${start * ROW}px`}
        style:padding-bottom={`${(items.length - end) * ROW}px`}
      >
        {#each shown as clip (clip.id)}
          <ClipCard {clip} now={tick} selected={live.includes(clip.id)} onselect={(mode) => select(clip.id, mode)} />
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .shelf {
    display: flex;
    flex-direction: column;
    min-height: 0;
    height: 100%;
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--s2);
    padding: var(--s4) var(--s4) 0;
  }
  .head h2 {
    font-size: var(--fs-20);
  }
  .controls {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--s3);
    padding: var(--s3) var(--s4);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .selbar {
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin: 0 var(--s4) var(--s2);
    padding: var(--s2) var(--s3);
    border-radius: var(--r-md);
    background: var(--surface-2);
  }
  .scroll {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 0 var(--s4) var(--s4);
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    outline: none;
  }
  .empty {
    padding: var(--s5) var(--s2);
    text-align: center;
  }
  .full .controls,
  .full .scroll {
    padding-left: 0;
    padding-right: 0;
  }
  .full .selbar {
    margin-left: 0;
    margin-right: 0;
  }
</style>
