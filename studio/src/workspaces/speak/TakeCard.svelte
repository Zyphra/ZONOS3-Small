<script lang="ts">
  import { ChevronDown, ChevronRight, Download, Pause, Play, Repeat, Star, SquareArrowOutUpRight, UserRoundPlus } from '@lucide/svelte';
  import { go } from '../../app/nav';
  import RateBadge from '../../components/RateBadge.svelte';
  import ThenStrip from '../../components/ThenStrip.svelte';
  import Tooltip from '../../components/Tooltip.svelte';
  import Waveform from '../../components/Waveform.svelte';
  import WordDiff from '../../components/WordDiff.svelte';
  import { download, slug } from '../../lib/audio/files';
  import * as transport from '../../lib/audio/transport.svelte';
  import { wavBlob } from '../../lib/audio/wav';
  import { reportError } from '../../lib/errors';
  import { openNewVoice } from '../../lib/handoff.svelte';
  import { dragMaterial, focused } from '../../lib/material.svelte';
  import type { Generation, TakeSlot } from '../../lib/speak';
  import { clipPcm, getClipMeta, newestNote } from '../../lib/store/clips.svelte';
  import { getAudio } from '../../lib/store/db';
  import { stripTags } from '../../lib/text/tags';
  import { align } from '../../lib/text/wer';
  import DirectorRow from './DirectorRow.svelte';
  import { again, audition, direct, live, star } from './session.svelte';

  /**
   * One take: label, play, waveform (click to seek), WER badge and star; duration, TTFA and seed; the Heard-as diff.
   * Its open state adds the actions, the director's notes and the Then… strip. Draggable as clip material.
   */
  let { gen, take, ready }: { gen: Generation; take: TakeSlot; ready: boolean } = $props();

  const meta = $derived(take.clipId ? getClipMeta(take.clipId) : undefined);
  const keeper = $derived(!!take.clipId && gen.keeperId === take.clipId);
  const name = $derived(take.wildcard ? `${take.label} · Wildcard` : take.label);
  const what = $derived(gen.kind === 'grid' ? `cell ${take.label}` : `take ${name}`);
  const heardNote = $derived(meta ? newestNote(meta, 'heard') : undefined);
  const heard = $derived(heardNote ? align(stripTags(String(heardNote.params.script ?? gen.params.script)), heardNote.text) : null);
  const checking = $derived(!!take.clipId && !!live.checking[take.clipId]);
  const current = $derived(!!take.clipId && transport.now.clipId === take.clipId);
  const playing = $derived(current && transport.now.playing);
  const isOpen = $derived(
    !!take.clipId && (live.open[gen.id] !== undefined ? live.open[gen.id] === take.clipId : (gen.keeperId ?? (gen.takes.length === 1 ? gen.takes[0].clipId : null)) === take.clipId),
  );
  const firstRef = $derived(gen.params.voiceRefs.find((r) => r.kind !== 'default'));
  /** Voice from a description: a Default-voice take with instructions is offered as a voice prominently. */
  const designed = $derived(!firstRef && !!take.instructions);
  const cut = $derived(meta?.provenance.finishReason === 'length');

  function togglePlay() {
    if (!take.clipId) return;
    if (playing) transport.pause();
    else if (current) transport.resume();
    else audition(take.clipId);
  }

  function seek(t: number) {
    if (!take.clipId) return;
    if (current) transport.seek(t);
    else {
      live.auditioned = take.clipId;
      transport.playClip(take.clipId, t).catch((e) => reportError(e));
    }
  }

  function toggleOpen() {
    live.open[gen.id] = isOpen ? null : take.clipId;
  }

  async function save() {
    if (!take.clipId || !meta) return;
    try {
      let blob = await getAudio(take.clipId);
      if (!blob) {
        const { pcm, sr } = await clipPcm(take.clipId);
        blob = wavBlob(pcm, sr);
      }
      download(blob, `${slug(meta.name)}-${slug(take.label)}.wav`);
    } catch (e) {
      reportError(e);
    }
  }

  function saveAsVoice() {
    if (!take.clipId) return;
    openNewVoice({
      clipId: take.clipId,
      refText: stripTags(gen.params.script).replace(/\s+/g, ' ').trim(),
      description: designed ? take.instructions : undefined,
    });
  }

  function onfocusin() {
    if (!take.clipId || !meta) return;
    focused.material = { kind: 'clip', clipId: take.clipId };
    focused.label = meta.name;
  }
</script>

{#if take.clipId && meta}
  <article
    class="take enter"
    class:keeper
    class:open={isOpen}
    class:auditioned={live.auditioned === take.clipId}
    aria-label={`${gen.kind === 'grid' ? 'Cell' : 'Take'} ${name}, ${meta.duration.toFixed(1)} s${keeper ? ', kept' : ''}`}
    data-take={take.label}
    data-clip-id={take.clipId}
    draggable="true"
    ondragstart={(e) => take.clipId && dragMaterial(e, { kind: 'clip', clipId: take.clipId })}
    {onfocusin}
  >
    <div class="top">
      {#if take.wildcard}
        <Tooltip text="Same note, more variation">
          <button type="button" class="label-btn" aria-expanded={isOpen} aria-label={`Take ${name}: ${isOpen ? 'hide' : 'show'} actions`} onclick={toggleOpen}>
            {#if isOpen}<ChevronDown size={14} strokeWidth={2} />{:else}<ChevronRight size={14} strokeWidth={2} />{/if}{name}
          </button>
        </Tooltip>
      {:else}
        <button type="button" class="label-btn" aria-expanded={isOpen} aria-label={`Take ${name}: ${isOpen ? 'hide' : 'show'} actions`} onclick={toggleOpen}>
          {#if isOpen}<ChevronDown size={14} strokeWidth={2} />{:else}<ChevronRight size={14} strokeWidth={2} />{/if}{name}
        </button>
      {/if}
      <button type="button" class="icon-btn sm" aria-label={playing ? `Pause ${what}` : `Play ${what}`} onclick={togglePlay}>
        {#if playing}<Pause size={16} strokeWidth={1.75} />{:else}<Play size={16} strokeWidth={1.75} />{/if}
      </button>
      <div class="wave">
        <Waveform
          peaks={meta.peaks}
          duration={meta.duration}
          hue="var(--speech)"
          height={32}
          position={current ? transport.now.position : null}
          onSeek={seek}
        />
      </div>
      {#if heard}
        <RateBadge rate={heard.rate} unit={heard.unit} />
      {:else if checking}
        <span class="badge plain">Checking…</span>
      {/if}
      <button
        type="button"
        class="icon-btn sm star"
        class:on={keeper}
        aria-pressed={keeper}
        aria-label={keeper ? `Unstar ${what}` : `Star ${what}`}
        onclick={() => take.clipId && star(gen.id, take.clipId)}
      >
        <Star size={16} strokeWidth={1.75} fill={keeper ? 'currentColor' : 'none'} />
      </button>
    </div>

    <div class="meta">
      <span class="mono small muted">
        {meta.duration.toFixed(1)} s{#if meta.provenance.ttfaMs != null}&nbsp;· TTFA {(meta.provenance.ttfaMs / 1000).toFixed(2)} s{/if} · seed {take.seed}
      </span>
      {#if cut}<span class="badge warn">Cut at the length limit</span>{/if}
      {#if keeper && gen.keptByBest}<span class="kept small">Kept by Best of N</span>{/if}
      {#if designed && !isOpen}
        <button type="button" class="btn sm" onclick={saveAsVoice}><UserRoundPlus size={14} strokeWidth={1.75} />Save as voice</button>
      {/if}
    </div>

    {#if heard && heardNote}
      <div class="heard">
        <span class="hlabel">Heard as</span>
        <WordDiff ops={heard.ops} unit={heard.unit} />
      </div>
    {/if}

    {#if isOpen}
      <div class="actions">
        {#if designed}
          <button type="button" class="btn sm btn-primary-ish" onclick={saveAsVoice}><UserRoundPlus size={14} strokeWidth={1.75} />Save as voice</button>
        {/if}
        <button type="button" class="btn sm" onclick={save}><Download size={14} strokeWidth={1.75} />Download</button>
        {#if !designed}
          <button type="button" class="btn sm" onclick={saveAsVoice}><UserRoundPlus size={14} strokeWidth={1.75} />Save as voice</button>
        {/if}
        <button type="button" class="btn sm" onclick={() => go(`/clip/${take.clipId}`)}><SquareArrowOutUpRight size={14} strokeWidth={1.75} />Open clip</button>
        <button type="button" class="btn sm" disabled={!ready} onclick={() => again(take.seed)}><Repeat size={14} strokeWidth={1.75} />Again with this seed</button>
      </div>
      <DirectorRow takeLabel={name} disabled={!ready} ondirect={(note) => direct(gen.id, take.id, note)} />
      <ThenStrip material={{ kind: 'clip', clipId: take.clipId }} resultLabel={`take ${name}`} />
    {/if}
  </article>
{:else}
  <article class="take pending" aria-label={`${gen.kind === 'grid' ? 'Cell' : 'Take'} ${name}, rendering`} aria-busy="true">
    <div class="top">
      <span class="label-btn static">{name}</span>
      <div class="wave bar"><span style:width={`${Math.min(100, ((live.progress[take.id] ?? 0) / 8) * 100)}%`}></span></div>
      <span class="mono small muted">{live.progress[take.id] ? `${live.progress[take.id].toFixed(1)} s` : 'Queued'}</span>
    </div>
  </article>
{/if}

<style>
  .take {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding: var(--s3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface);
    box-shadow: var(--shadow-1);
  }
  .take.keeper,
  .take.open {
    border-color: var(--line-strong);
  }
  .take.auditioned {
    border-color: var(--text-3);
  }
  .top {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  .wave {
    flex: 1;
    min-width: 0;
  }
  .label-btn {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-height: 28px;
    padding: 0 4px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--text);
    font-weight: 600;
    font-size: var(--fs-14);
    white-space: nowrap;
  }
  .label-btn:hover {
    background: var(--surface-2);
  }
  .label-btn.static {
    padding-left: 20px;
  }
  .star.on {
    color: var(--text);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }
  .kept {
    margin-left: auto;
    font-weight: 500;
    color: var(--text);
  }
  .heard {
    display: flex;
    gap: var(--s2);
    align-items: baseline;
  }
  .hlabel {
    flex: none;
    font-size: var(--fs-13);
    font-weight: 500;
    color: var(--text-2);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .btn-primary-ish {
    border-color: var(--text);
  }
  .pending {
    opacity: 0.85;
  }
  .bar {
    height: 6px;
    border-radius: var(--r-pill);
    background: var(--surface-2);
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    background: var(--speech);
    transition: width var(--t) var(--ease);
  }
  @media (max-width: 759px) {
    .label-btn {
      min-height: 44px;
    }
  }
</style>
