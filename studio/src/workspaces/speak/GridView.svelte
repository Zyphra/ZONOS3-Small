<script lang="ts">
  import { Check } from '@lucide/svelte';
  import RateBadge from '../../components/RateBadge.svelte';
  import Waveform from '../../components/Waveform.svelte';
  import * as transport from '../../lib/audio/transport.svelte';
  import { reportError } from '../../lib/errors';
  import { dimension } from '../../lib/grid';
  import { dragMaterial } from '../../lib/material.svelte';
  import { media } from '../../lib/media.svelte';
  import type { Generation, TakeSlot } from '../../lib/speak';
  import { getClipMeta, newestNote } from '../../lib/store/clips.svelte';
  import { adopt, audition, live } from './session.svelte';

  /**
   * A delivery-grid generation as a matrix: Dimension A values across, B values down, with axis labels. Each cell has
   * its value labels, a mini waveform and the WER badge. Desktop: hovering a cell 300 ms plays it, leaving stops it.
   * Click auditions; Adopt takes the cell's instructions and stars it.
   */
  let { gen }: { gen: Generation } = $props();

  const HOVER_MS = 300;
  const a = $derived(dimension(gen.dims?.a ?? 'Pace'));
  const b = $derived(gen.dims?.b ? dimension(gen.dims.b) : null);
  const rows = $derived(b ? b.values.map((v) => v.label) : [null]);

  let hoverTimer = 0;
  let hoverPlaying: string | null = null;

  function cellAt(col: number, row: number): TakeSlot | undefined {
    return gen.takes.find((t) => t.cell?.col === col && t.cell?.row === row);
  }

  function enter(e: PointerEvent, take: TakeSlot) {
    if (media.phone || e.pointerType !== 'mouse' || !take.clipId) return;
    const id = take.clipId;
    clearTimeout(hoverTimer);
    hoverTimer = window.setTimeout(() => {
      hoverPlaying = id;
      transport.playClip(id).catch((err) => reportError(err));
    }, HOVER_MS);
  }

  function leave(take: TakeSlot) {
    clearTimeout(hoverTimer);
    if (hoverPlaying && hoverPlaying === take.clipId && transport.now.clipId === take.clipId && live.auditioned !== take.clipId) transport.stop();
    hoverPlaying = null;
  }

  function rate(take: TakeSlot) {
    const m = take.clipId ? getClipMeta(take.clipId) : undefined;
    const n = m ? newestNote(m, 'heard') : undefined;
    return n && typeof n.params.rate === 'number' ? { rate: n.params.rate, unit: n.params.unit === 'CER' ? ('CER' as const) : ('WER' as const) } : null;
  }
</script>

<div class="grid" style:--cols={a.values.length} role="table" aria-label={`Delivery grid: ${a.name}${b ? ` × ${b.name}` : ''}`}>
  <div role="row" class="axis-row">
    <div role="columnheader" class="corner">
      <span class="axis">{a.name} →</span>
      {#if b}<span class="axis">{b.name} ↓</span>{/if}
    </div>
    {#each a.values as v (v.label)}
      <div role="columnheader" class="colhead small muted">{v.label}</div>
    {/each}
  </div>
  {#each rows as rowLabel, r (r)}
    <div role="row" class="cells-row">
      <div role="rowheader" class="rowhead small muted">{rowLabel ?? ''}</div>
      {#each a.values as _, c (c)}
        {@const take = cellAt(c, r)}
        <div role="cell" class="cell-wrap">
          {#if take}
            {@const meta = take.clipId ? getClipMeta(take.clipId) : undefined}
            {@const keeper = !!take.clipId && gen.keeperId === take.clipId}
            {@const wer = rate(take)}
            <div
              class="cell"
              class:keeper
              class:auditioned={!!take.clipId && live.auditioned === take.clipId}
              class:playing={!!take.clipId && transport.now.clipId === take.clipId && transport.now.playing}
              role="group"
              aria-label={take.label}
              draggable={!!take.clipId}
              ondragstart={(e) => take.clipId && dragMaterial(e, { kind: 'clip', clipId: take.clipId })}
              onpointerenter={(e) => enter(e, take)}
              onpointerleave={() => leave(take)}
            >
              <button
                type="button"
                class="aud"
                disabled={!take.clipId}
                aria-label={`Audition ${take.label}`}
                onclick={() => take.clipId && audition(take.clipId)}
              >
                <span class="small">{take.label}</span>
                {#if meta}
                  <Waveform peaks={meta.peaks} duration={meta.duration} hue="var(--speech)" height={24} />
                {:else}
                  <span class="faint small mono">{live.progress[take.id] ? `${live.progress[take.id].toFixed(1)} s` : 'Queued'}</span>
                {/if}
              </button>
              <div class="foot">
                {#if wer}
                  <RateBadge rate={wer.rate} unit={wer.unit} />
                {:else if take.clipId && live.checking[take.clipId]}
                  <span class="badge plain">Checking…</span>
                {/if}
                {#if keeper}
                  <span class="badge plain"><Check size={11} strokeWidth={2.5} />Adopted</span>
                {:else if take.clipId}
                  <button type="button" class="btn sm adopt" onclick={() => adopt(gen.id, take)}>Adopt</button>
                {/if}
              </div>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/each}
</div>

<style>
  .grid {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .axis-row,
  .cells-row {
    display: grid;
    grid-template-columns: 64px repeat(var(--cols), minmax(0, 1fr));
    gap: var(--s2);
    align-items: stretch;
  }
  .rowhead {
    align-self: center;
  }
  .cell-wrap {
    display: flex;
  }
  .cell-wrap > .cell {
    flex: 1;
    min-width: 0;
  }
  .corner {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .axis {
    font-size: var(--fs-12);
    font-weight: 600;
    color: var(--text);
  }
  .colhead {
    align-self: end;
    text-align: center;
  }
  .cell {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
    padding: var(--s2);
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: var(--surface);
    min-height: 92px;
  }
  .cell.auditioned,
  .cell.playing {
    border-color: var(--text-3);
  }
  .cell.keeper {
    border-color: var(--text);
  }
  .aud {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--s1);
    padding: 2px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--text-2);
    text-align: left;
    cursor: pointer;
  }
  .aud:hover:not(:disabled) {
    background: var(--surface-2);
  }
  .foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--s1);
    min-height: 28px;
  }
  .adopt {
    height: 26px;
    padding: 0 var(--s2);
    opacity: 0;
  }
  .cell:hover .adopt,
  .cell:focus-within .adopt,
  .cell.auditioned .adopt {
    opacity: 1;
  }
  @media (hover: none) {
    .adopt {
      opacity: 1;
    }
  }
  @media (max-width: 759px) {
    .axis-row,
    .cells-row {
      grid-template-columns: 56px repeat(var(--cols), minmax(0, 1fr));
    }
    .adopt {
      opacity: 1;
      height: 36px;
    }
  }
</style>
