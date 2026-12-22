<script lang="ts">
  import { Plus, Trash2 } from '@lucide/svelte';
  import Drawer from './Drawer.svelte';
  import { relTime } from '../../components/ClipCard.svelte';
  import { deleteDoc, listDocs } from '../../lib/store/docs.svelte';
  import type { DocRecord } from '../../lib/store/types';

  /** Saved conversations (docs of kind 'conversation'), newest first, with New. */
  let {
    open = $bindable(false),
    currentId,
    onopen,
    onnew,
  }: { open?: boolean; currentId: string | null; onopen: (id: string) => void; onnew: () => void } = $props();

  let docs = $state<DocRecord[]>([]);

  async function refresh() {
    docs = (await listDocs('conversation')).sort((a, b) => b.updated - a.updated);
  }

  $effect(() => {
    if (open) void refresh();
  });

  async function remove(id: string) {
    await deleteDoc(id);
    await refresh();
    if (id === currentId) onnew();
  }
</script>

<Drawer bind:open title="Conversations">
  <button
    type="button"
    class="btn"
    onclick={() => {
      onnew();
      open = false;
    }}><Plus size={18} strokeWidth={1.75} /> New conversation</button
  >
  <ul class="list">
    {#each docs as d (d.id)}
      <li class:current={d.id === currentId}>
        <button
          type="button"
          class="open"
          aria-current={d.id === currentId ? 'true' : undefined}
          onclick={() => {
            onopen(d.id);
            open = false;
          }}
        >
          <span class="title">{d.title || 'Conversation'}</span>
          <span class="small muted">{relTime(d.updated, Date.now())}</span>
        </button>
        <button type="button" class="icon-btn sm" aria-label={`Delete ${d.title || 'conversation'}`} onclick={() => remove(d.id)}>
          <Trash2 size={16} strokeWidth={1.75} />
        </button>
      </li>
    {:else}
      <li class="muted small empty">No conversations yet.</li>
    {/each}
  </ul>
</Drawer>

<style>
  .list {
    list-style: none;
    margin: var(--s4) 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s1);
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--s2);
    border-radius: var(--r-sm);
  }
  li.current {
    background: var(--surface-2);
  }
  .open {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: var(--s2) var(--s3);
    border: 0;
    background: transparent;
    color: var(--text);
    text-align: left;
    border-radius: var(--r-sm);
  }
  .open:hover {
    background: var(--surface-2);
  }
  .title {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .empty {
    padding: var(--s3);
  }
</style>
