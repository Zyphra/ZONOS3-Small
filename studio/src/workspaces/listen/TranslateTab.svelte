<script lang="ts">
  import LanguageSelect from '../../components/LanguageSelect.svelte';
  import ThenStrip from '../../components/ThenStrip.svelte';
  import { invoke } from '../../lib/instruments';
  import { prefs } from '../../lib/store/prefs.svelte';
  import type { ClipMeta } from '../../lib/store/types';
  import Earlier from './Earlier.svelte';
  import { noteTitle } from './format';
  import NoteText from './NoteText.svelte';
  import RunButton from './RunButton.svelte';
  import { isRunning, runSpeakTranslation, runTranslate } from './state.svelte';

  /** Translate: a language and Translate; the newest translation with Copy, "Speak it in the original voice", Then…. */
  let { meta }: { meta: ClipMeta } = $props();

  const notes = $derived(meta.notes.filter((n) => n.kind === 'translation').sort((a, b) => b.created - a.created));
  const latest = $derived(notes[0]);
  const running = $derived(isRunning('translate', meta.id));
  const speaking = $derived(isRunning('speak', meta.id));
</script>

<div class="tab stack">
  <div class="row bottom">
    <LanguageSelect bind:value={prefs.lastLanguage} label="Translate into" showLabel />
    <span class="grow"></span>
    <RunButton label="Translate" busyLabel="Translating…" busy={running} primary onclick={() => runTranslate(meta.id, prefs.lastLanguage)} />
  </div>
  {#if running}
    <p class="muted" role="status">Translating into {prefs.lastLanguage}…</p>
  {/if}
  {#if latest}
    <div class="result panel enter">
      <NoteText clipId={meta.id} note={latest} title={noteTitle(latest)} then={false} />
      <Earlier clipId={meta.id} notes={notes.slice(1)} />
    </div>
    <div class="row actions" role="group" aria-label="Translation actions">
      <button type="button" class="btn sm" onclick={(e) => invoke('copy', { kind: 'text', text: latest.text }, e.currentTarget)}>Copy</button>
      <RunButton
        label="Speak it in the original voice"
        busyLabel="Speaking…"
        busy={speaking}
        small
        onclick={(e) =>
          runSpeakTranslation(
            meta.id,
            typeof latest.params.language === 'string' ? latest.params.language : prefs.lastLanguage,
            e.currentTarget as HTMLElement,
          )}
      />
    </div>
    <ThenStrip material={{ kind: 'text', text: latest.text, source: { clipId: meta.id, noteId: latest.id } }} resultLabel="the translation" />
  {:else if !running}
    <p class="empty muted">Translates the speech into the language you pick. Speak it in the original voice afterwards.</p>
  {/if}
</div>

<style>
  .bottom {
    align-items: flex-end;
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
