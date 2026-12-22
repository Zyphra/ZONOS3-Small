<script lang="ts">
  import { Play } from '@lucide/svelte';
  import { relTime } from '../../components/ClipCard.svelte';
  import { playClip } from '../../lib/audio/transport.svelte';
  import { formatDuration, KIND_HUE, KIND_ICON, KIND_LABEL } from '../../lib/clip-kinds';
  import { dragMaterial } from '../../lib/material.svelte';
  import { clips } from '../../lib/store/clips.svelte';

  /** Every clip made from this one (its `sources` include it), newest first. */
  let { clipId, now }: { clipId: string; now: number } = $props();

  const derived = $derived(clips.list.filter((c) => c.sources.includes(clipId)));
</script>

<section class="panel derived" aria-labelledby={`derived-${clipId}`}>
  <h2 id={`derived-${clipId}`}>Derived clips</h2>
  {#if derived.length}
    <ul>
      {#each derived as c (c.id)}
        {@const Icon = KIND_ICON[c.kind]}
        <li draggable="true" ondragstart={(e) => dragMaterial(e, { kind: 'clip', clipId: c.id })}>
          <span class="icon" style:color={KIND_HUE[c.kind]} title={KIND_LABEL[c.kind]}><Icon size={18} strokeWidth={1.75} /></span>
          <div class="grow">
            <a href={`#/clip/${c.id}`} class="name">{c.name}</a>
            <span class="faint small">{KIND_LABEL[c.kind]} · <span class="mono">{formatDuration(c.duration)}</span> · {relTime(c.created, now)}</span>
          </div>
          <button type="button" class="icon-btn sm" aria-label={`Play ${c.name}`} onclick={() => void playClip(c.id)}>
            <Play size={16} strokeWidth={1.75} />
          </button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="muted">None yet. Clips made from this one appear here.</p>
  {/if}
</section>

<style>
  .derived {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s4) var(--s5);
  }
  h2 {
    font-size: var(--fs-16);
    font-weight: 500;
    letter-spacing: 0;
  }
  ul {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  li {
    display: flex;
    align-items: center;
    gap: var(--s3);
    padding: var(--s2) var(--s3);
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: var(--surface);
  }
  .icon {
    display: inline-flex;
  }
  .grow {
    display: flex;
    flex-direction: column;
  }
  .name {
    color: var(--text);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
