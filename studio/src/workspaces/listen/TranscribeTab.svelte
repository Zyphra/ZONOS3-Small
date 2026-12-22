<script lang="ts">
  import Switch from '../../components/Switch.svelte';
  import ThenStrip from '../../components/ThenStrip.svelte';
  import TranscriptView from '../../components/TranscriptView.svelte';
  import { relTime } from '../../components/ClipCard.svelte';
  import { download, slug } from '../../lib/audio/files';
  import { reportError } from '../../lib/errors';
  import { respeak } from '../../lib/flows/open';
  import { openNewVoice } from '../../lib/handoff.svelte';
  import { invoke } from '../../lib/instruments';
  import type { ClipMeta, Note, Region } from '../../lib/store/types';
  import Earlier from './Earlier.svelte';
  import { noteTitle, transcriptMarkdown, transcriptPlain } from './format';
  import RunButton from './RunButton.svelte';
  import { isRunning, listen, liveText, renameSpeaker, runTranscribe } from './state.svelte';

  /** Transcribe: options, the live or newest transcript with speaker renaming, its actions and Then… strip. */
  let { meta, region, onTranslate }: { meta: ClipMeta; region: Region | null; onTranslate: () => void } = $props();

  const opts = listen.transcribe;
  const uid = Math.random().toString(36).slice(2, 9);
  const notes = $derived(meta.notes.filter((n) => n.kind === 'transcript').sort((a, b) => b.created - a.created));
  const latest = $derived<Note | undefined>(notes[0]);
  const running = $derived(isRunning('transcribe', meta.id));
  const live = $derived(liveText('transcribe', meta.id));
  let respeaking = $state(false);

  const rename = (k: number, name: string) => renameSpeaker(meta.id, k, name);

  async function doRespeak() {
    respeaking = true;
    try {
      await respeak(meta.id, region ?? undefined);
    } catch (err) {
      reportError(err, () => void doRespeak());
    } finally {
      respeaking = false;
    }
  }

  function makeVoice() {
    openNewVoice({ clipId: meta.id, region: region ? { ...region } : undefined });
  }
</script>

<div class="tab stack">
  <div class="options">
    <!-- one or the other: the model marks pauses only in transcripts without speaker labels -->
    <Switch bind:checked={opts.speakerLabels} label="Speaker labels" onchange={(on) => on && (opts.pauses = false)} />
    <Switch bind:checked={opts.pauses} label="Pause marks" onchange={(on) => on && (opts.speakerLabels = false)} />
    <label class="sr-only" for={`ctx-${uid}`}>Context: words just before this recording</label>
    <input
      id={`ctx-${uid}`}
      class="input context"
      placeholder="Context: words just before this recording (optional)"
      bind:value={opts.context}
    />
    <details class="adv">
      <summary>Instructions</summary>
      <label class="sr-only" for={`ins-${uid}`}>Transcription instructions</label>
      <input id={`ins-${uid}`} class="input" placeholder="Optional, e.g. spell product names as written" bind:value={opts.instructions} />
    </details>
    <span class="grow"></span>
    <RunButton label="Transcribe" busyLabel="Transcribing…" busy={running} primary onclick={() => runTranscribe(meta.id)} />
  </div>

  {#if running || latest}
    <div class="result panel enter">
      {#if running}
        <TranscriptView text={live ?? ''} speakerNames={meta.speakerNames} clipId={meta.id} streaming />
        <p class="meta faint small" role="status">Transcribing…</p>
      {:else if latest}
        <TranscriptView text={latest.text} speakerNames={meta.speakerNames} onRename={rename} clipId={meta.id} noteId={latest.id} />
        <p class="meta faint small">{noteTitle(latest)} · {relTime(latest.created, Date.now())}</p>
      {/if}
      <Earlier clipId={meta.id} notes={notes.slice(1)} speakerNames={meta.speakerNames} />
    </div>
    {#if latest && !running}
      <div class="row actions" role="group" aria-label="Transcript actions">
        <button type="button" class="btn sm" onclick={(e) => invoke('copy', { kind: 'text', text: transcriptPlain(latest.text, meta.speakerNames) }, e.currentTarget)}
          >Copy</button
        >
        <button type="button" class="btn sm" onclick={() => download(transcriptPlain(latest.text, meta.speakerNames), `${slug(meta.name)}.txt`, 'text/plain')}
          >Download .txt</button
        >
        <button
          type="button"
          class="btn sm"
          onclick={() => download(transcriptMarkdown(meta.name, latest.text, meta.speakerNames), `${slug(meta.name)}.md`, 'text/markdown')}
          >Download .md</button
        >
        <button type="button" class="btn sm" disabled={respeaking} onclick={doRespeak}>{respeaking ? 'Re-speaking…' : 'Re-speak'}</button>
        <button type="button" class="btn sm" onclick={makeVoice}>Make voice from this clip</button>
        <button type="button" class="btn sm" onclick={onTranslate}>Translate…</button>
      </div>
      <ThenStrip material={{ kind: 'text', text: latest.text, source: { clipId: meta.id, noteId: latest.id } }} resultLabel="the transcript" />
    {/if}
  {:else}
    <p class="empty muted">No transcript yet. Transcribe streams the words in as they are recognized.</p>
  {/if}
</div>

<style>
  .options {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s3) var(--s4);
  }
  .context {
    flex: 1 1 300px;
    max-width: 420px;
  }
  .adv summary {
    cursor: pointer;
    color: var(--text-2);
    width: max-content;
  }
  .adv[open] {
    flex-basis: 100%;
    order: 1;
  }
  .adv .input {
    margin-top: var(--s2);
    width: 100%;
  }
  .result {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s4);
    min-height: 120px;
  }
  .meta {
    margin: 0;
  }
  .empty {
    margin: var(--s3) 0;
  }
</style>
