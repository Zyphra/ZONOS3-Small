<script lang="ts">
  import { tick } from 'svelte';
  import { formatDuration, KIND_HUE, KIND_ICON, KIND_LABEL } from '../lib/clip-kinds';
  import { clips } from '../lib/store/clips.svelte';
  import type { ClipMeta } from '../lib/store/types';
  import Modal from './Modal.svelte';

  /** A modal list of shelf clips with search: type to filter, arrows to move, Enter (or a click) to pick. */
  let {
    open = $bindable(false),
    title = 'Choose a clip',
    filter,
    onpick,
  }: { open?: boolean; title?: string; filter?: (c: ClipMeta) => boolean; onpick: (clipId: string) => void } = $props();

  const uid = Math.random().toString(36).slice(2, 9);
  let query = $state('');
  let active = $state(0);
  let input = $state<HTMLInputElement>();
  let list = $state<HTMLDivElement>();

  function matches(c: ClipMeta, q: string): boolean {
    if (!q) return true;
    if (c.name.toLocaleLowerCase().includes(q)) return true;
    return c.notes.some((n) => n.kind === 'transcript' && n.text.toLocaleLowerCase().includes(q));
  }

  const items = $derived.by(() => {
    const q = query.trim().toLocaleLowerCase();
    return clips.list.filter((c) => (!filter || filter(c)) && matches(c, q));
  });

  $effect(() => {
    if (!open) return;
    query = '';
    active = 0;
    tick().then(() => input?.focus());
  });

  function pick(id: string) {
    open = false;
    onpick(id);
  }

  function move(to: number) {
    if (!items.length) return;
    active = Math.max(0, Math.min(items.length - 1, to));
    tick().then(() => list?.querySelector(`#cc-${uid}-${active}`)?.scrollIntoView({ block: 'nearest' }));
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') move(active + 1);
    else if (e.key === 'ArrowUp') move(active - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(items.length - 1);
    else if (e.key === 'Enter' && items[active]) pick(items[active].id);
    else return;
    e.preventDefault();
  }
</script>

<Modal bind:open {title} width={520}>
  <div class="chooser">
    <input
      bind:this={input}
      class="input"
      type="search"
      placeholder="Search clips and transcripts"
      aria-label="Search clips"
      role="combobox"
      aria-expanded="true"
      aria-controls={`cc-${uid}`}
      aria-autocomplete="list"
      aria-activedescendant={items[active] ? `cc-${uid}-${active}` : undefined}
      bind:value={query}
      oninput={() => (active = 0)}
      {onkeydown}
    />
    <div bind:this={list} id={`cc-${uid}`} class="list" role="listbox" aria-label="Shelf clips">
      {#each items as c, i (c.id)}
        {@const Icon = KIND_ICON[c.kind]}
        <div
          id={`cc-${uid}-${i}`}
          role="option"
          tabindex="-1"
          aria-selected={i === active}
          class="opt"
          class:active={i === active}
          onclick={() => pick(c.id)}
          onkeydown={(e) => e.key === 'Enter' && pick(c.id)}
          onpointermove={() => (active = i)}
        >
          <span class="icon" style:color={KIND_HUE[c.kind]}><Icon size={18} strokeWidth={1.75} /></span>
          <span class="name">{c.name}</span>
          <span class="meta faint small">{KIND_LABEL[c.kind]}</span>
          <span class="mono small muted">{formatDuration(c.duration)}</span>
        </div>
      {:else}
        <p class="faint empty">{clips.list.length ? 'No clip matches.' : 'The shelf is empty: record, upload or generate a clip first.'}</p>
      {/each}
    </div>
  </div>
</Modal>

<style>
  .chooser {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
  }
  .list {
    display: flex;
    flex-direction: column;
    max-height: min(420px, 60dvh);
    overflow: auto;
  }
  .opt {
    display: grid;
    grid-template-columns: 24px 1fr auto auto;
    align-items: center;
    gap: var(--s2);
    min-height: 44px;
    padding: 0 var(--s2);
    border-radius: var(--r-xs);
    cursor: pointer;
  }
  .opt.active {
    background: var(--surface-2);
  }
  .icon {
    display: inline-flex;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .empty {
    margin: var(--s3) 0;
  }
</style>
