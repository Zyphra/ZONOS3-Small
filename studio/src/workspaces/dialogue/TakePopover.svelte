<script lang="ts">
  import { ExternalLink, Play, Plus, Star } from '@lucide/svelte';
  import { go } from '../../app/nav';
  import { playClip } from '../../lib/audio/transport.svelte';
  import { formatDuration } from '../../lib/clip-kinds';
  import type { DialogueLine, LineTake } from '../../lib/dialogue';
  import { MAX_NOTE_CHARS, NOTE_CHIPS } from '../../lib/director';
  import { isWildcard } from '../../lib/flows/dialogue';
  import { getClipMeta } from '../../lib/store/clips.svelte';
  import Popover from '../../components/Popover.svelte';
  import RateBadge from '../../components/RateBadge.svelte';
  import ThenStrip from '../../components/ThenStrip.svelte';
  import Tooltip from '../../components/Tooltip.svelte';

  /** A line take: play, keep, director's notes (3 new takes per note) and the Then… strip. */
  let {
    open = $bindable(false),
    anchor,
    line,
    take,
    label,
    disabledReason,
    onkeep,
    onnote,
  }: {
    open?: boolean;
    anchor: HTMLElement | null | undefined;
    line: DialogueLine;
    take: LineTake;
    /** "t2". */
    label: string;
    /** Why notes can't be sent now (server not ready), or ''. */
    disabledReason: string;
    onkeep: () => void;
    onnote: (note: string) => void;
  } = $props();

  let custom = $state('');
  let adding = $state(false);
  let customInput = $state<HTMLInputElement>();
  $effect(() => {
    if (adding) customInput?.focus();
  });
  const meta = $derived(getClipMeta(take.clipId));
  const keeper = $derived(line.keeperClipId === take.clipId);

  function note(n: string) {
    open = false;
    onnote(n);
  }

  function submitCustom(e: SubmitEvent) {
    e.preventDefault();
    const n = custom.trim();
    if (!n) return;
    custom = '';
    adding = false;
    note(n);
  }
</script>

<Popover bind:open {anchor} width={400} label={`Take ${label}`}>
  <div class="take-pop">
    <div class="head">
      <strong>Take {label}</strong>
      {#if take.note}<span class="chip">{take.note}</span>{/if}
      {#if isWildcard(take)}<span class="badge plain" title="Same note, more variation">Wildcard</span>{/if}
      {#if take.wer !== undefined && take.unit}<RateBadge rate={take.wer} unit={take.unit} />{/if}
      <span class="mono faint small">{meta ? formatDuration(meta.duration) : ''} · seed {take.seed}</span>
    </div>
    <div class="row">
      <button type="button" class="btn sm" onclick={() => playClip(take.clipId)}><Play size={16} strokeWidth={1.75} /> Play</button>
      <button type="button" class="btn sm" aria-pressed={keeper} onclick={onkeep}>
        <Star size={16} strokeWidth={1.75} fill={keeper ? 'currentColor' : 'none'} />
        {keeper ? 'Keeper' : 'Keep this take'}
      </button>
      <button type="button" class="btn sm btn-ghost" onclick={() => go(`/clip/${take.clipId}`)}><ExternalLink size={16} strokeWidth={1.75} /> Open clip</button>
    </div>
    <div class="notes" role="group" aria-label="Director's notes: 3 new takes with this note">
      <span class="label">Director's notes</span>
      <div class="chips">
        {#each NOTE_CHIPS as n (n)}
          <Tooltip text={disabledReason}>
            <button type="button" class="chip" disabled={!!disabledReason} onclick={() => note(n)}>{n}</button>
          </Tooltip>
        {/each}
        {#if !adding}
          <button type="button" class="chip" disabled={!!disabledReason} onclick={() => (adding = true)}><Plus size={14} strokeWidth={1.75} /> Note</button>
        {/if}
      </div>
      {#if adding}
        <form class="custom" onsubmit={submitCustom}>
          <input bind:this={customInput} class="input" aria-label="Your note for the next takes" maxlength={MAX_NOTE_CHARS} placeholder="e.g. Sound surprised" bind:value={custom} />
          <button type="submit" class="btn sm" disabled={!custom.trim() || !!disabledReason}>Add note</button>
        </form>
      {/if}
    </div>
    <ThenStrip material={{ kind: 'clip', clipId: take.clipId }} resultLabel={`take ${label}`} />
  </div>
</Popover>

<style>
  .take-pop {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s3);
  }
  .head,
  .row,
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }
  .notes {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .custom {
    display: flex;
    gap: var(--s2);
  }
  .custom .input {
    flex: 1;
  }
</style>
