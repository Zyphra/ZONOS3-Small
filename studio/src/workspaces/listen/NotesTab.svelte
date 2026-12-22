<script lang="ts">
  import { download, slug } from '../../lib/audio/files';
  import { isLabelled } from '../../lib/flows/notes';
  import type { ClipMeta, Note, NoteKind } from '../../lib/store/types';
  import Earlier from './Earlier.svelte';
  import { notesMarkdown, noteTitle } from './format';
  import NoteText from './NoteText.svelte';
  import RunButton from './RunButton.svelte';
  import { isRunning, renameSpeaker, runNotes } from './state.svelte';

  /** Notes: the Meeting notes recipe's Summary, Action items and Transcript, with Export .md. */
  let { meta }: { meta: ClipMeta } = $props();

  const running = $derived(isRunning('notes', meta.id));
  const byKind = (kind: NoteKind, keep: (n: Note) => boolean = () => true) =>
    meta.notes.filter((n) => n.kind === kind && keep(n)).sort((a, b) => b.created - a.created);
  const summaries = $derived(byKind('summary'));
  const actions = $derived(byKind('actions'));
  const transcript = $derived(byKind('transcript', isLabelled)[0]);
  const any = $derived(!!(summaries[0] || actions[0]));

  function exportMd() {
    const md = notesMarkdown(meta.name, { summary: summaries[0]?.text, actions: actions[0]?.text, transcript: transcript?.text }, meta.speakerNames);
    download(md, `${slug(meta.name)}-notes.md`, 'text/markdown');
  }
</script>

<div class="tab stack">
  <div class="row">
    <RunButton label="Make notes" busyLabel="Making notes…" busy={running} primary onclick={() => runNotes(meta.id)} />
    <span class="faint small grow cap">Runs the Meeting notes recipe: transcript, summary, action items.</span>
    <button type="button" class="btn" disabled={!any} onclick={exportMd}>Export .md</button>
  </div>
  {#if running}
    <p class="muted" role="status">Making notes: transcript, then summary and action items…</p>
  {/if}

  {#if any || transcript}
    <div class="pair">
      <section class="panel card enter" aria-labelledby="notes-summary">
        <h3 id="notes-summary">Summary</h3>
        {#if summaries[0]}
          <NoteText clipId={meta.id} note={summaries[0]} title={noteTitle(summaries[0])} />
          <Earlier clipId={meta.id} notes={summaries.slice(1)} />
        {:else}
          <p class="muted">No summary yet.</p>
        {/if}
      </section>
      <section class="panel card enter" aria-labelledby="notes-actions">
        <h3 id="notes-actions">Action items</h3>
        {#if actions[0]}
          <NoteText clipId={meta.id} note={actions[0]} title={noteTitle(actions[0])} />
          <Earlier clipId={meta.id} notes={actions.slice(1)} />
        {:else}
          <p class="muted">No action items yet.</p>
        {/if}
      </section>
    </div>
    {#if transcript}
      <section class="panel card enter" aria-labelledby="notes-transcript">
        <h3 id="notes-transcript">Transcript</h3>
        <NoteText
          clipId={meta.id}
          note={transcript}
          title={noteTitle(transcript)}
          speakerNames={meta.speakerNames}
          onRename={(k, name) => renameSpeaker(meta.id, k, name)}
        />
      </section>
    {/if}
    <p class="faint small caveat">Written by the model: check it against the recording.</p>
  {:else if !running}
    <p class="empty muted">Make notes transcribes the recording with speaker labels, then writes a short summary and the action items.</p>
  {/if}
</div>

<style>
  .pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--s4);
  }
  @media (max-width: 759px) {
    .cap {
      order: 3;
      flex-basis: 100%;
    }
    .pair {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s4);
    min-width: 0;
  }
  h3 {
    font-size: var(--fs-16);
    font-weight: 500;
    letter-spacing: 0;
  }
  .card p {
    margin: 0;
  }
  .caveat,
  .empty {
    margin: 0;
  }
</style>
