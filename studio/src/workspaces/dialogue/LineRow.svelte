<script lang="ts">
  import { GripVertical, LoaderCircle, Star, X } from '@lucide/svelte';
  import { playClip } from '../../lib/audio/transport.svelte';
  import type { DialogueDoc, DialogueLine, LineTake } from '../../lib/dialogue';
  import { dragMaterial, focused } from '../../lib/material.svelte';
  import { getClipMeta } from '../../lib/store/clips.svelte';
  import RateBadge from '../../components/RateBadge.svelte';
  import TagEditor from '../../components/TagEditor.svelte';
  import Tooltip from '../../components/Tooltip.svelte';
  import TakePopover from './TakePopover.svelte';

  /**
   * One line: speaker select, text with tag pills, optional instructions ("Direct"), the take strip (keeper waveform,
   * takes as chips, star), Render and Delete. The grip reorders by drag, or with the Up/Down arrow keys.
   */
  let {
    doc,
    line,
    index,
    busy,
    disabledReason,
    onrender,
    onnote,
    ondelete,
    onmove,
    ondragline,
  }: {
    doc: DialogueDoc;
    line: DialogueLine;
    index: number;
    busy: boolean;
    disabledReason: string;
    onrender: () => void;
    onnote: (take: LineTake, note: string) => void;
    ondelete: () => void;
    /** Moves this line by `delta` places. */
    onmove: (delta: number) => void;
    /** HTML5 drag of this line started (`true`) or ended (`false`). */
    ondragline: (dragging: boolean) => void;
  } = $props();

  /** null: shown when the line has instructions. */
  let directOpen = $state<boolean | null>(null);
  const direct = $derived(directOpen ?? !!line.instructions);
  let auditioned = $state<string | null>(null);
  let popTake = $state<LineTake | null>(null);
  let popOpen = $state(false);
  let popAnchor = $state<HTMLElement | null>(null);

  const n = $derived(index + 1);
  const member = $derived(doc.cast.find((c) => c.id === line.castId));
  const keeperMeta = $derived(line.keeperClipId ? getClipMeta(line.keeperClipId) : undefined);
  const keeperTake = $derived(line.takes.find((t) => t.clipId === line.keeperClipId));
  /** The take the star acts on: the last auditioned one, else the keeper. */
  const starTarget = $derived(line.takes.find((t) => t.clipId === auditioned) ?? keeperTake ?? line.takes[line.takes.length - 1]);
  const starIndex = $derived(starTarget ? line.takes.indexOf(starTarget) + 1 : 0);

  function changed() {
    if (line.keeperClipId) line.stale = true;
  }

  function setText(v: string) {
    if (v === line.text) return;
    line.text = v;
    line.draft = undefined;
    changed();
  }

  function setInstructions(v: string) {
    if (v === (line.instructions ?? '')) return;
    line.instructions = v || undefined;
    changed();
  }

  function setCast(e: Event) {
    line.castId = (e.currentTarget as HTMLSelectElement).value;
    changed();
  }

  function keep(take: LineTake) {
    line.keeperClipId = take.clipId;
  }

  function openTake(take: LineTake, e: MouseEvent) {
    auditioned = take.clipId;
    void playClip(take.clipId);
    popAnchor = e.currentTarget as HTMLElement;
    popTake = take;
    popOpen = true;
  }

  function onGripKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    onmove(e.key === 'ArrowUp' ? -1 : 1);
    const grip = e.currentTarget as HTMLElement;
    requestAnimationFrame(() => grip.isConnected && grip.focus());
  }

  function onDragStart(e: DragEvent) {
    if (!e.dataTransfer) return;
    e.dataTransfer.setData('application/x-zonos-line', line.id);
    e.dataTransfer.effectAllowed = 'move';
    ondragline(true);
  }
</script>

<li class="line" data-line-id={line.id} data-testid="dialogue-line">
  <button
    type="button"
    class="icon-btn sm grip"
    draggable="true"
    aria-label={`Reorder line ${n}: drag, or press the Up and Down arrow keys`}
    ondragstart={onDragStart}
    ondragend={() => ondragline(false)}
    onkeydown={onGripKey}
  >
    <GripVertical size={16} strokeWidth={1.75} />
  </button>
  <div class="who">
    <span class="dot" style:background={`var(--spk-${(member?.hue ?? 0) + 1})`} aria-hidden="true"></span>
    <select class="select" aria-label={`Speaker of line ${n}`} value={line.castId} onchange={setCast}>
      {#each doc.cast as c (c.id)}
        <option value={c.id}>{c.name || 'Unnamed'}</option>
      {/each}
    </select>
  </div>
  <div class="text">
    <TagEditor
      bind:value={() => line.text, setText}
      label={`Line ${n} text`}
      rows={1}
      autogrow
      voiceCount={doc.cast.length}
      showCounter={false}
      placeholder="Write what this speaker says"
    />
    {#if direct}
      <input
        class="input instructions"
        aria-label={`Instructions for line ${n}`}
        placeholder="How to say it, e.g. teasing, a little sheepish"
        value={line.instructions ?? ''}
        oninput={(e) => setInstructions(e.currentTarget.value)}
      />
    {/if}
    {#if line.stale || line.draft}
      <div class="badges">
        {#if line.stale && line.keeperClipId}<span class="badge warn" title="Edited since the kept take was rendered">Changed</span>{/if}
        {#if line.draft}<span class="badge plain" title="Written by the model">Draft</span>{/if}
      </div>
    {/if}
  </div>
  <button type="button" class="btn sm direct" aria-pressed={direct} aria-label={`Direct line ${n}: instructions`} onclick={() => (directOpen = !direct)}>Direct</button>
  <div class="strip">
    {#if keeperMeta}
      <button
        type="button"
        class="keeper"
        draggable="true"
        aria-label={`Play the kept take of line ${n}`}
        ondragstart={(e) => dragMaterial(e, { kind: 'clip', clipId: keeperMeta.id })}
        onfocus={() => {
          focused.material = { kind: 'clip', clipId: keeperMeta.id };
          focused.label = keeperMeta.name;
        }}
        onclick={() => playClip(keeperMeta.id)}
      >
        <svg viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
          {#each keeperMeta.peaks.filter((_, i) => i % 4 === 0) as p, i (i)}
            <rect x={i * 2} y={10 - Math.max(0.5, p * 10)} width="1.2" height={Math.max(1, p * 20)} />
          {/each}
        </svg>
      </button>
    {:else}
      <span class="no-take faint small">{busy ? 'Rendering…' : 'No take yet'}</span>
    {/if}
    {#if line.takes.length}
      <div class="takes" role="group" aria-label={`Takes of line ${n}`}>
        {#each line.takes as t, i (t.clipId)}
          <button
            type="button"
            class="chip take"
            aria-pressed={line.keeperClipId === t.clipId}
            aria-label={`Take t${i + 1}${t.note ? ` (${t.note})` : ''}${line.keeperClipId === t.clipId ? ', kept' : ''}: play and direct`}
            draggable="true"
            ondragstart={(e) => dragMaterial(e, { kind: 'clip', clipId: t.clipId })}
            onclick={(e) => openTake(t, e)}
          >
            t{i + 1}
          </button>
        {/each}
      </div>
      {#if starTarget}
        <button
          type="button"
          class="icon-btn sm star"
          aria-pressed={line.keeperClipId === starTarget.clipId}
          aria-label={`Keep take t${starIndex}`}
          onclick={() => keep(starTarget)}
        >
          <Star size={16} strokeWidth={1.75} fill={line.keeperClipId === starTarget.clipId ? 'currentColor' : 'none'} />
        </button>
      {/if}
      {#if keeperTake?.wer !== undefined && keeperTake.unit}<RateBadge rate={keeperTake.wer} unit={keeperTake.unit} />{/if}
    {/if}
  </div>
  <Tooltip text={disabledReason}>
    <button type="button" class="btn sm" disabled={busy || !line.text.trim() || !!disabledReason} onclick={onrender}>
      {#if busy}<LoaderCircle size={16} strokeWidth={1.75} class="spin" />{/if}
      {busy ? 'Rendering' : 'Render'}
    </button>
  </Tooltip>
  <button type="button" class="icon-btn sm del" aria-label={`Delete line ${n}`} onclick={ondelete}><X size={16} strokeWidth={1.75} /></button>
</li>

{#if popTake}
  <TakePopover
    bind:open={popOpen}
    anchor={popAnchor}
    {line}
    take={popTake}
    label={`t${line.takes.indexOf(popTake) + 1}`}
    {disabledReason}
    onkeep={() => popTake && keep(popTake)}
    onnote={(note) => popTake && onnote(popTake, note)}
  />
{/if}

<style>
  .line {
    display: grid;
    grid-template-columns: auto 150px minmax(0, 1fr) auto auto auto auto;
    grid-template-areas: 'grip who text direct strip render del';
    align-items: start;
    gap: var(--s2);
    padding: var(--s1) 0;
  }
  .grip {
    grid-area: grip;
    cursor: grab;
    color: var(--text-3);
    margin-top: 2px;
  }
  .who {
    grid-area: who;
  }
  .text {
    grid-area: text;
  }
  .direct {
    grid-area: direct;
  }
  .strip {
    grid-area: strip;
  }
  .line > :global(.tt) {
    grid-area: render;
  }
  .del {
    grid-area: del;
  }
  .who {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  .who .select {
    width: 100%;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: none;
  }
  .text {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
    min-width: 0;
  }
  .instructions {
    font-size: var(--fs-13);
  }
  .badges {
    display: flex;
    gap: var(--s1);
  }
  .strip {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
  }
  .keeper {
    width: 110px;
    height: 32px;
    padding: 2px 4px;
    border: 1px solid var(--line);
    border-radius: var(--r-xs);
    background: var(--surface-2);
    cursor: pointer;
    flex: none;
  }
  .keeper svg {
    width: 100%;
    height: 100%;
    fill: var(--speech);
  }
  .no-take {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 110px;
    height: 32px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-xs);
    flex: none;
  }
  .takes {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s1);
  }
  .take {
    font-family: var(--mono);
    font-size: var(--fs-12);
    padding: 2px 8px;
  }
  .star[aria-pressed='true'] {
    color: var(--text);
  }
  :global(.spin) {
    animation: spin 1s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  /* Narrower editor (shelf open, tablet): the take strip moves under the text. */
  @container lines (max-width: 979px) {
    .line {
      grid-template-columns: auto 140px minmax(0, 1fr) auto auto auto;
      grid-template-areas:
        'grip who text direct render del'
        '. . strip strip strip strip';
    }
  }
  /* Phone: one column. */
  @container lines (max-width: 559px) {
    .line {
      grid-template-columns: auto auto minmax(0, 1fr) auto auto;
      grid-template-areas:
        'grip who who render del'
        'text text text text text'
        'direct direct strip strip strip';
      padding: var(--s2) 0;
      border-bottom: 1px solid var(--line);
    }
    .strip {
      flex-wrap: wrap;
    }
    .direct {
      justify-self: start;
    }
  }
</style>
