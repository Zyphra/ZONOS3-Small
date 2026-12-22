<script lang="ts">
  import ThenStrip from '../../components/ThenStrip.svelte';
  import TranscriptView from '../../components/TranscriptView.svelte';
  import { relTime } from '../../components/ClipCard.svelte';
  import type { Material } from '../../lib/material.svelte';
  import type { Note } from '../../lib/store/types';

  /**
   * One note shown as text material: a caption line, the text (a TranscriptView for transcripts) and its Then… strip.
   */
  let {
    clipId,
    note,
    title,
    speakerNames = {},
    onRename,
    then = true,
  }: {
    clipId: string;
    note: Note;
    title: string;
    speakerNames?: Record<number, string>;
    onRename?: (k: number, name: string) => void;
    then?: boolean;
  } = $props();

  const material = $derived<Material>({ kind: 'text', text: note.text, source: { clipId, noteId: note.id } });
</script>

<div class="note">
  {#if note.kind === 'transcript'}
    <TranscriptView text={note.text} {speakerNames} {onRename} {clipId} noteId={note.id} />
  {:else}
    <div class="text" data-material="text" data-clip-id={clipId} data-note-id={note.id}>{note.text || '(no text)'}</div>
  {/if}
  <p class="meta faint small">{title} · {relTime(note.created, Date.now())}</p>
  {#if then}
    <ThenStrip {material} resultLabel={title} />
  {/if}
</div>

<style>
  .note {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    min-width: 0;
  }
  .text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    line-height: 1.6;
    user-select: text;
  }
  .meta {
    margin: 0;
  }
</style>
