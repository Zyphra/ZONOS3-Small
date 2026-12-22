<script lang="ts">
  import type { Note } from '../../lib/store/types';
  import { noteTitle } from './format';
  import NoteText from './NoteText.svelte';
  import { renameSpeaker } from './state.svelte';

  /** Older results of a task, newest first, collapsed under "Earlier results". */
  let { clipId, notes, speakerNames = {} }: { clipId: string; notes: Note[]; speakerNames?: Record<number, string> } = $props();
</script>

{#if notes.length}
  <details class="earlier">
    <summary>Earlier results <span class="mono faint">({notes.length})</span></summary>
    <div class="list">
      {#each notes as n (n.id)}
        <div class="item">
          {#if n.question}<p class="q small muted">{n.question}</p>{/if}
          <NoteText {clipId} note={n} title={noteTitle(n)} {speakerNames} onRename={(k, name) => renameSpeaker(clipId, k, name)} />
        </div>
      {/each}
    </div>
  </details>
{/if}

<style>
  .earlier summary {
    cursor: pointer;
    color: var(--text-2);
    font-size: var(--fs-13);
    font-weight: 500;
    width: max-content;
  }
  .list {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    margin-top: var(--s3);
  }
  .item {
    padding-top: var(--s3);
    border-top: 1px solid var(--line);
  }
  .q {
    margin: 0 0 var(--s2);
  }
</style>
