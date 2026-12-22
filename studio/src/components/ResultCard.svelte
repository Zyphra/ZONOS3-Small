<script lang="ts">
  import { GripVertical, Play, Square, X } from '@lucide/svelte';
  import { playClip } from '../lib/audio/transport.svelte';
  import { formatDuration, KIND_HUE } from '../lib/clip-kinds';
  import { openResult } from '../lib/instruments';
  import { dragMaterial } from '../lib/material.svelte';
  import { closeCard, resultMaterial, stopCard, type ResultCardState } from '../lib/results.svelte';
  import { getClipMeta } from '../lib/store/clips.svelte';
  import ThenStrip from './ThenStrip.svelte';
  import TranscriptView from './TranscriptView.svelte';
  import Waveform from './Waveform.svelte';

  /**
   * One instrument run: its label, streaming text or the new clip's waveform, Open, Stop while running, and its own
   * Then… strip. `placement` 'anchored' positions it under the invoking control (kept in place if that control goes
   * away); 'panel' and 'sheet' are laid out by the host.
   */
  let { card, placement }: { card: ResultCardState; placement: 'anchored' | 'panel' | 'sheet' } = $props();

  let el = $state<HTMLElement>();
  let pos = $state<{ left: number; top: number } | null>(null);

  const material = $derived(card.result ? resultMaterial(card.result) : null);
  const clip = $derived(card.result?.kind === 'clip' ? getClipMeta(card.result.clipId) : undefined);
  const note = $derived(
    card.result?.kind === 'note' ? getClipMeta(card.result.clipId)?.notes.find((n) => card.result?.kind === 'note' && n.id === card.result.noteId) : undefined,
  );
  const noteClipId = $derived(card.result?.kind === 'note' ? card.result.clipId : undefined);
  const isTranscript = $derived(note?.kind === 'transcript' || (!note && card.label === 'Transcribe'));
  const title = $derived(`${card.label} · ${card.subject}`);

  function place() {
    if (placement !== 'anchored' || !el) return;
    const a = card.anchor;
    if (!a?.isConnected) return;
    const r = a.getBoundingClientRect();
    const p = el.getBoundingClientRect();
    let top = r.bottom + 6;
    if (top + p.height > innerHeight - 8) top = Math.max(8, r.top - p.height - 6);
    const left = Math.min(Math.max(8, r.left), innerWidth - p.width - 8);
    pos = { left, top };
  }

  $effect(() => {
    if (placement !== 'anchored') return;
    void card.text;
    void card.state;
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  });

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    closeCard(card.id);
    if (card.anchor?.isConnected) card.anchor.focus();
  }
</script>

<!-- Escape closes the card while focus is inside it. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  bind:this={el}
  class="result pop enter {placement}"
  aria-label={title}
  style:left={placement === 'anchored' && pos ? `${pos.left}px` : undefined}
  style:top={placement === 'anchored' && pos ? `${pos.top}px` : undefined}
  style:visibility={placement === 'anchored' && !pos ? 'hidden' : undefined}
  {onkeydown}
>
  <!-- Dragging is a pointer shortcut; Then… and Open cover the keyboard. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <header draggable={!!material} ondragstart={(e) => material && dragMaterial(e, material)}>
    {#if material}<span class="grip" aria-hidden="true"><GripVertical size={16} strokeWidth={1.75} /></span>{/if}
    <h3>{title}</h3>
    <button type="button" class="icon-btn sm" aria-label="Close result" onclick={() => closeCard(card.id)}><X size={18} strokeWidth={1.75} /></button>
  </header>

  <div class="body" aria-live="polite" aria-busy={card.state === 'running'}>
    {#if clip}
      <div class="clip">
        <button type="button" class="icon-btn" aria-label={`Play ${clip.name}`} onclick={() => playClip(clip.id)}><Play size={18} strokeWidth={1.75} /></button>
        <div class="grow"><Waveform peaks={clip.peaks} duration={clip.duration} hue={KIND_HUE[clip.kind]} height={40} /></div>
        <span class="mono small muted">{formatDuration(clip.duration)}</span>
      </div>
      <p class="small muted name">{clip.name}</p>
    {:else if card.text}
      {#if isTranscript}
        <TranscriptView text={card.text} clipId={noteClipId} noteId={note?.id} streaming={card.state === 'running'} />
      {:else}
        <p class="text" data-material="text" data-clip-id={noteClipId} data-note-id={note?.id}>{card.text}</p>
      {/if}
    {:else if card.state === 'running'}
      <p class="muted small">Working…</p>
    {/if}
  </div>

  {#if card.state === 'running' || (card.result && card.result.kind !== 'text')}
    <div class="row actions">
      {#if card.result && card.result.kind !== 'text'}
        <button type="button" class="btn sm" onclick={() => card.result && openResult(card.result)}>Open</button>
      {/if}
      {#if card.state === 'running'}
        <button type="button" class="btn sm" onclick={() => stopCard(card.id)}><Square size={14} strokeWidth={1.75} /> Stop</button>
      {/if}
    </div>
  {/if}

  {#if card.state === 'done' && material}
    <ThenStrip {material} resultLabel={title} />
  {/if}
</section>

<style>
  .result {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    width: 420px;
    max-width: calc(100vw - 16px);
    max-height: min(70dvh, 560px);
    overflow: auto;
    padding: var(--s3) var(--s4) var(--s4);
  }
  .anchored {
    position: fixed;
    z-index: 55;
  }
  .sheet {
    width: 100%;
    max-width: none;
    border-radius: var(--r-lg) var(--r-lg) 0 0;
  }
  header {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  header[draggable='true'] {
    cursor: grab;
  }
  h3 {
    flex: 1;
    min-width: 0;
    margin: 0;
    font-size: var(--fs-14);
    font-weight: 500;
    letter-spacing: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .grip {
    display: inline-flex;
    color: var(--text-3);
  }
  .text {
    margin: 0;
    white-space: pre-wrap;
    user-select: text;
  }
  .clip {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  .name {
    margin: 0;
  }
  .actions {
    gap: var(--s2);
  }
</style>
