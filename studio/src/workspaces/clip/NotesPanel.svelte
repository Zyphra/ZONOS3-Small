<script lang="ts">
  import type { ClipMeta, Note, NoteKind } from '../../lib/store/types';
  import NoteView from './NoteView.svelte';

  /** The clip's notes: the newest of each kind, older ones under "Earlier results". */
  let { clip, now }: { clip: ClipMeta; now: number } = $props();

  const ORDER: NoteKind[] = ['transcript', 'translation', 'caption', 'answer', 'summary', 'actions', 'heard'];

  const groups = $derived(
    ORDER.map((kind) => ({
      kind,
      notes: clip.notes.filter((n) => n.kind === kind).sort((a, b) => b.created - a.created),
    })).filter((g) => g.notes.length),
  );
  const earlier = $derived(groups.flatMap((g) => g.notes.slice(1)).sort((a: Note, b: Note) => b.created - a.created));
</script>

<section class="panel notes" aria-labelledby={`notes-${clip.id}`}>
  <h2 id={`notes-${clip.id}`}>Notes</h2>
  {#if groups.length}
    {#each groups as g (g.kind)}
      <NoteView {clip} note={g.notes[0]} {now} />
    {/each}
    {#if earlier.length}
      <details class="earlier">
        <summary class="small muted">Earlier results ({earlier.length})</summary>
        <div class="stack">
          {#each earlier as n (n.id)}
            <NoteView {clip} note={n} {now} />
          {/each}
        </div>
      </details>
    {/if}
  {:else}
    <p class="muted">No notes yet. Transcribe, translate, describe or ask about this clip and the results land here.</p>
  {/if}
</section>

<style>
  .notes {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    padding: var(--s4) var(--s5);
  }
  h2 {
    font-size: var(--fs-16);
    font-weight: 500;
    letter-spacing: 0;
  }
  .earlier summary {
    cursor: pointer;
  }
  .earlier .stack {
    margin-top: var(--s3);
    gap: var(--s4);
  }
</style>
