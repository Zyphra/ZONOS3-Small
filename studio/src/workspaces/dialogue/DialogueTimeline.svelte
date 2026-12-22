<script lang="ts" module>
  import type { DialogueDoc } from '../../lib/dialogue';
  import { lineSeconds } from '../../lib/flows/dialogue';

  export interface TimelineBlock {
    lineId: string;
    castId: string;
    index: number;
    start: number;
    seconds: number;
    estimated: boolean;
  }

  /** Blocks in line order: keeper durations (or 0.07 s/char estimates) separated by the gap. */
  export function timelineBlocks(doc: DialogueDoc): { blocks: TimelineBlock[]; total: number } {
    const gap = doc.gapMs / 1000;
    let t = 0;
    const blocks = doc.lines.map((l, index) => {
      const { seconds, estimated } = lineSeconds(l);
      const b = { lineId: l.id, castId: l.castId, index, start: t, seconds, estimated };
      t += seconds + gap;
      return b;
    });
    return { blocks, total: Math.max(0, t - gap) };
  }
</script>

<script lang="ts">
  import { getClipMeta } from '../../lib/store/clips.svelte';

  /**
   * One lane per cast member; each line is a block at its place in the sequence. Lines without a take are dashed
   * estimates. Clicking a rendered block plays the dialogue from it; `position` (seconds) draws the playhead.
   */
  let { doc, position, onplay }: { doc: DialogueDoc; position: number | null; onplay: (lineId: string) => void } = $props();

  const layout = $derived(timelineBlocks(doc));
  const span = $derived(Math.max(1, layout.total));
  const step = $derived(span <= 12 ? 2 : span <= 30 ? 5 : span <= 90 ? 10 : 30);
  const ticks = $derived(Array.from({ length: Math.floor(span / step) + 1 }, (_, i) => i * step));
  const pct = (t: number) => `${(t / span) * 100}%`;

  function bars(clipId: string | undefined): number[] {
    const p = clipId ? getClipMeta(clipId)?.peaks : undefined;
    return p ? p.filter((_, i) => i % 4 === 0) : [];
  }
</script>

<section class="timeline" aria-labelledby="tl-head">
  <h2 id="tl-head" class="label">Timeline</h2>
  <div class="grid">
    <div class="axis" aria-hidden="true">
      {#each ticks as t (t)}
        <span class="tick mono" style:left={pct(t)}>{t} s</span>
      {/each}
    </div>
    {#each doc.cast as c (c.id)}
      <div class="lane-label" style:color={`var(--spk-${c.hue + 1})`}>{c.name || 'Unnamed'}</div>
      <div class="lane" role="group" aria-label={`${c.name || 'Unnamed'} lane`}>
        {#each layout.blocks.filter((b) => b.castId === c.id) as b (b.lineId)}
          {@const line = doc.lines[b.index]}
          {#if b.estimated}
            <span class="block est" style:left={pct(b.start)} style:width={pct(b.seconds)} title={`Line ${b.index + 1}: no take yet (about ${b.seconds.toFixed(1)} s)`}>
              <span class="sr-only">Line {b.index + 1}: no take yet</span>
            </span>
          {:else}
            <button
              type="button"
              class="block"
              style:left={pct(b.start)}
              style:width={pct(b.seconds)}
              style:--c={`var(--spk-${c.hue + 1})`}
              aria-label={`Play from line ${b.index + 1} (${b.seconds.toFixed(1)} s)`}
              onclick={() => onplay(b.lineId)}
            >
              <svg viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
                {#each bars(line?.keeperClipId) as p, i (i)}
                  <rect x={i * 2} y={10 - Math.max(0.5, p * 10)} width="1.2" height={Math.max(1, p * 20)} />
                {/each}
              </svg>
            </button>
          {/if}
        {/each}
        {#if position !== null}
          <span class="playhead" style:left={pct(Math.min(position, span))} aria-hidden="true"></span>
        {/if}
      </div>
    {/each}
  </div>
</section>

<style>
  .timeline {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .timeline h2 {
    margin: 0;
  }
  .grid {
    display: grid;
    grid-template-columns: 96px minmax(0, 1fr);
    gap: var(--s2) var(--s3);
    align-items: center;
  }
  .axis {
    grid-column: 2;
    position: relative;
    height: 18px;
    border-bottom: 1px solid var(--line);
  }
  .tick {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    font-size: var(--fs-12);
    color: var(--text-3);
    white-space: nowrap;
  }
  .tick:first-child {
    transform: none;
  }
  .lane-label {
    font-weight: 500;
    font-size: var(--fs-13);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .lane {
    position: relative;
    height: 40px;
    border-radius: var(--r-xs);
    background: var(--surface-2);
  }
  .block {
    position: absolute;
    top: 5px;
    bottom: 5px;
    min-width: 6px;
    padding: 2px 3px;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-xs);
    background: var(--surface);
    cursor: pointer;
  }
  .block svg {
    width: 100%;
    height: 100%;
    fill: var(--c);
  }
  .block:hover {
    border-color: var(--text-2);
  }
  .block.est {
    border-style: dashed;
    background: transparent;
    cursor: default;
  }
  .playhead {
    position: absolute;
    top: -4px;
    bottom: -4px;
    width: 2px;
    margin-left: -1px;
    background: var(--text);
    pointer-events: none;
  }
  @media (max-width: 759px) {
    .grid {
      grid-template-columns: 64px minmax(0, 1fr);
    }
  }
</style>
