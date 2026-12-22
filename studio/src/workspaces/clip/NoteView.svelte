<script lang="ts" module>
  import type { NoteKind } from '../../lib/store/types';

  export const NOTE_LABEL: Record<NoteKind, string> = {
    transcript: 'Transcript',
    translation: 'Translation',
    caption: 'Caption',
    answer: 'Answer',
    summary: 'Summary',
    actions: 'Action items',
    heard: 'Heard as',
  };
</script>

<script lang="ts">
  import { GripVertical } from '@lucide/svelte';
  import ThenStrip from '../../components/ThenStrip.svelte';
  import TranscriptView from '../../components/TranscriptView.svelte';
  import { relTime } from '../../components/ClipCard.svelte';
  import { dragMaterial, type Material } from '../../lib/material.svelte';
  import { updateClip } from '../../lib/store/clips.svelte';
  import type { ClipMeta, Note } from '../../lib/store/types';

  /** One note on a clip: text material (draggable, selectable) with its own Then… strip; transcripts rename speakers. */
  let { clip, note, now }: { clip: ClipMeta; note: Note; now: number } = $props();

  const material = $derived<Material>({ kind: 'text', text: note.text, source: { clipId: clip.id, noteId: note.id } });
  const language = $derived(typeof note.params.language === 'string' ? note.params.language : '');
  const title = $derived(`${NOTE_LABEL[note.kind]}${language ? ` · ${language}` : ''}`);

  function renameSpeaker(k: number, name: string) {
    void updateClip(clip.id, { speakerNames: { ...clip.speakerNames, [k]: name } });
  }
</script>

<article class="note" aria-label={`${title}, ${relTime(note.created, now)}`}>
  <header class="head">
    <h4>{title}</h4>
    <span class="faint small">· {relTime(note.created, now)}</span>
    <span class="grip faint" draggable="true" title="Drag this text onto a workspace" aria-hidden="true" ondragstart={(e) => dragMaterial(e, material)}
      ><GripVertical size={16} strokeWidth={1.75} /></span
    >
  </header>
  {#if note.question}
    <p class="question muted">Q: {note.question}</p>
  {/if}
  {#if note.kind === 'transcript'}
    <TranscriptView text={note.text} speakerNames={clip.speakerNames} onRename={renameSpeaker} clipId={clip.id} noteId={note.id} />
  {:else}
    <p class="text" data-material="text" data-clip-id={clip.id} data-note-id={note.id}>{note.text}</p>
  {/if}
  <ThenStrip {material} resultLabel={title} />
</article>

<style>
  .note {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .head {
    display: flex;
    align-items: baseline;
    gap: var(--s1);
  }
  h4 {
    margin: 0;
    font-size: var(--fs-13);
    font-weight: 500;
  }
  .grip {
    margin-left: auto;
    cursor: grab;
    padding: 0 var(--s1);
  }
  .question {
    margin: 0;
    font-size: var(--fs-13);
  }
  .text {
    margin: 0;
    white-space: pre-wrap;
    line-height: 1.5;
  }
</style>
