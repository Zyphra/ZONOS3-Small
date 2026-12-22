<script lang="ts">
  import { Ellipsis, Pause, Play } from '@lucide/svelte';
  import type { Snippet } from 'svelte';
  import ClipMenu from '../../components/ClipMenu.svelte';
  import ThenStrip from '../../components/ThenStrip.svelte';
  import Waveform from '../../components/Waveform.svelte';
  import WaveView from '../../components/WaveView.svelte';
  import * as transport from '../../lib/audio/transport.svelte';
  import { KIND_HUE, KIND_ICON } from '../../lib/clip-kinds';
  import { reportError } from '../../lib/errors';
  import { dragMaterial, focused } from '../../lib/material.svelte';
  import { getClipMeta } from '../../lib/store/clips.svelte';
  import type { ClipKind, ClipMeta } from '../../lib/store/types';
  import { stripTags } from '../../lib/text/tags';

  /**
   * A Sound result (a generated take, an extension or a stitch): title, mono meta, play + waveform (Wave | Spectrum
   * when expanded), the "Heard as" check, optional actions and the Then… strip. Draggable as clip material once the
   * clip exists; focusing anything inside makes it the palette's material.
   */
  let {
    clipId,
    kind,
    title,
    meta,
    progress = null,
    failed = null,
    checking = false,
    pending = false,
    compact = false,
    expanded = $bindable(false),
    then = true,
    heardRow = true,
    oncheck,
    actions,
  }: {
    clipId: string | null;
    kind: ClipKind;
    title: string;
    meta: string;
    /** While audio streams in: seconds received of the requested length. */
    progress?: { received: number; seconds: number } | null;
    failed?: string | null;
    checking?: boolean;
    pending?: boolean;
    /** A small waveform with an Expand button that shows the Wave | Spectrum view. */
    compact?: boolean;
    expanded?: boolean;
    then?: boolean;
    /** Shows the "Heard as" check row. */
    heardRow?: boolean;
    /** Runs the check when there is no result yet. */
    oncheck?: () => void;
    actions?: Snippet;
  } = $props();

  let menuOpen = $state(false);
  let menuBtn = $state<HTMLButtonElement>();

  const clip = $derived(clipId ? getClipMeta(clipId) : undefined);
  const Icon = $derived(KIND_ICON[kind]);
  const current = $derived(!!clipId && transport.now.clipId === clipId);
  const playing = $derived(current && transport.now.playing);

  /** The newest caption or transcript note: what the check heard. */
  function heardOf(c: ClipMeta | undefined): string | null {
    let best: ClipMeta['notes'][number] | undefined;
    for (const n of c?.notes ?? []) if ((n.kind === 'caption' || n.kind === 'transcript') && (!best || n.created >= best.created)) best = n;
    if (!best) return null;
    return best.kind === 'transcript' ? stripTags(best.text) : best.text;
  }
  const heard = $derived(heardOf(clip));

  function togglePlay() {
    if (!clipId) return;
    if (playing) transport.pause();
    else if (current) transport.resume();
    else transport.playClip(clipId).catch((e) => reportError(e));
  }

  function seek(t: number) {
    if (!clipId) return;
    if (current) transport.seek(t);
    else transport.playClip(clipId, t).catch((e) => reportError(e));
  }

  /** Clip material source: draggable once the clip exists, and the palette's focus. */
  function material(node: HTMLElement, p: { clipId: string | null; label: string }) {
    let cur = p;
    const sync = () => (node.draggable = !!cur.clipId);
    const start = (e: DragEvent) => {
      if (cur.clipId) dragMaterial(e, { kind: 'clip', clipId: cur.clipId });
    };
    const focus = () => {
      if (!cur.clipId) return;
      focused.material = { kind: 'clip', clipId: cur.clipId };
      focused.label = cur.label;
    };
    sync();
    node.addEventListener('dragstart', start);
    node.addEventListener('focusin', focus);
    return {
      update(next: { clipId: string | null; label: string }) {
        cur = next;
        sync();
      },
      destroy() {
        node.removeEventListener('dragstart', start);
        node.removeEventListener('focusin', focus);
      },
    };
  }
</script>

<article class="card enter" class:pending aria-label={title} data-clip-id={clipId} use:material={{ clipId, label: title }} style:--hue={KIND_HUE[kind]}>
  <header class="head">
    <span class="kind" aria-hidden="true"><Icon size={18} strokeWidth={1.75} /></span>
    <div class="titles">
      <h3 class="title">{title}</h3>
      <p class="meta small muted mono">{meta}</p>
    </div>
    {#if clipId && compact}
      <button type="button" class="btn btn-ghost sm" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
        {expanded ? 'Collapse' : 'Expand'}
      </button>
    {/if}
    {#if clipId}
      <button
        type="button"
        class="icon-btn sm"
        aria-label={`Actions for ${title}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        bind:this={menuBtn}
        onclick={() => (menuOpen = !menuOpen)}><Ellipsis size={18} strokeWidth={1.75} /></button
      >
    {/if}
  </header>

  {#if clipId}
    <div class="wave-row" class:tall={!compact || expanded}>
      <button type="button" class="icon-btn sm play" aria-label={playing ? `Pause ${title}` : `Play ${title}`} onclick={togglePlay}>
        {#if playing}<Pause size={16} strokeWidth={1.75} />{:else}<Play size={16} strokeWidth={1.75} />{/if}
      </button>
      <div class="wave">
        {#if compact && !expanded}
          <Waveform
            peaks={clip?.peaks}
            duration={clip?.duration ?? 0}
            hue={KIND_HUE[kind]}
            height={40}
            position={current ? transport.now.position : null}
            onSeek={seek}
          />
        {:else}
          <WaveView {clipId} surface="sound" height={compact ? 120 : 56} position={current ? transport.now.position : null} onSeek={seek} />
        {/if}
      </div>
    </div>
    {#if heardRow}
      <p class="heard" aria-live="polite">
        <span class="lbl">Heard as</span>
        {#if heard}
          <span class="txt">{heard}</span>
        {:else if checking}
          <span class="faint">Checking…</span>
        {:else if oncheck}
          <button type="button" class="btn btn-ghost sm" onclick={oncheck}>Check</button>
        {:else}
          <span class="faint">Not checked</span>
        {/if}
      </p>
    {/if}
  {:else if failed}
    <p class="hint bad" role="alert">{failed}</p>
  {:else if progress}
    <div class="progress" role="status">
      <span class="small muted">Generating… <span class="mono">{progress.received.toFixed(1)} / {progress.seconds} s</span></span>
      <progress max={progress.seconds} value={Math.min(progress.received, progress.seconds)} aria-label={`${title}: audio received`}></progress>
    </div>
  {/if}

  {#if actions}
    <div class="actions">{@render actions()}</div>
  {/if}

  {#if then && clipId}
    <ThenStrip material={{ kind: 'clip', clipId }} resultLabel={title} />
  {/if}
</article>

{#if clipId}
  <ClipMenu {clipId} anchor={menuBtn} bind:open={menuOpen} />
{/if}

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s4);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface);
    box-shadow: var(--shadow-1);
    min-width: 0;
  }
  .card.pending {
    border: 1px dashed var(--line-strong);
    background: var(--surface-2);
  }
  .head {
    display: flex;
    align-items: flex-start;
    gap: var(--s3);
  }
  .kind {
    display: inline-flex;
    flex: none;
    margin-top: 2px;
    color: var(--hue);
  }
  .titles {
    flex: 1;
    min-width: 0;
  }
  .title {
    margin: 0;
    font-size: var(--fs-14);
    font-weight: 500;
    letter-spacing: 0;
    line-height: 1.4;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    margin: 2px 0 0;
  }
  .wave-row {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  .wave-row.tall {
    align-items: flex-end;
  }
  .wave {
    flex: 1;
    min-width: 0;
  }
  .play {
    flex: none;
  }
  .heard {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: var(--s2);
    margin: 0;
    font-size: var(--fs-13);
  }
  .lbl {
    font-weight: 500;
    color: var(--text-2);
  }
  .txt {
    color: var(--text);
  }
  .progress {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
  }
  progress {
    width: 100%;
    height: 4px;
    accent-color: var(--sound);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }
</style>
