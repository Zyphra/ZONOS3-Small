<script lang="ts">
  import type { ClipMeta } from '../../lib/store/types';
  import Earlier from './Earlier.svelte';
  import { noteTitle } from './format';
  import NoteText from './NoteText.svelte';
  import RunButton from './RunButton.svelte';
  import { isRunning, runDescribe } from './state.svelte';

  /** Describe: a caption of the sounds and scene, with its Then… strip. */
  let { meta }: { meta: ClipMeta } = $props();

  const notes = $derived(meta.notes.filter((n) => n.kind === 'caption').sort((a, b) => b.created - a.created));
  const latest = $derived(notes[0]);
  const running = $derived(isRunning('describe', meta.id));
</script>

<div class="tab stack">
  <div class="row">
    <p class="foot faint small grow">Describes sounds and scenes. To describe a voice, use Ask.</p>
    <RunButton label="Describe" busyLabel="Describing…" busy={running} primary onclick={() => runDescribe(meta.id)} />
  </div>
  {#if running}
    <p class="muted" role="status">Listening to the clip…</p>
  {/if}
  {#if latest}
    <div class="result panel enter">
      <NoteText clipId={meta.id} note={latest} title={noteTitle(latest)} />
      <Earlier clipId={meta.id} notes={notes.slice(1)} />
    </div>
  {:else if !running}
    <p class="empty muted">No description yet.</p>
  {/if}
</div>

<style>
  .foot {
    margin: 0;
  }
  .result {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s4);
  }
  .empty {
    margin: var(--s3) 0;
  }
</style>
