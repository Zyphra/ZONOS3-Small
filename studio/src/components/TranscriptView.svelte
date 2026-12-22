<script lang="ts">
  import { segments } from '../lib/text/transcript';

  /**
   * A transcript split at `[speaker:k]`: each segment gets a speaker chip in `--spk-k` (click to rename), and
   * `[pause:x]` shows as a gap chip. The container is text material for the selection toolbar.
   */
  let {
    text,
    speakerNames = {},
    onRename,
    clipId,
    noteId,
    streaming = false,
  }: {
    text: string;
    speakerNames?: Record<number, string>;
    onRename?: (k: number, name: string) => void;
    clipId?: string;
    noteId?: string;
    streaming?: boolean;
  } = $props();

  const segs = $derived(segments(text));
  let editing = $state<number | null>(null);
  let draft = $state('');

  const nameOf = (k: number) => speakerNames[k] ?? `Speaker ${k}`;
  const spk = (k: number) => `var(--spk-${((k - 1) % 6) + 1})`;

  function startEdit(k: number) {
    if (!onRename) return;
    editing = k;
    draft = nameOf(k);
  }
  function commit() {
    if (editing != null && draft.trim()) onRename?.(editing, draft.trim());
    editing = null;
  }
</script>

<div class="transcript" data-material="text" data-clip-id={clipId} data-note-id={noteId} aria-busy={streaming}>
  {#each segs as seg, si (si)}
    <p class="tseg">
      {#if seg.speaker != null}
        {@const k = seg.speaker}
        {#if editing === k}
          <input
            class="input name-edit"
            aria-label={`Name for speaker ${k}`}
            bind:value={draft}
            onblur={commit}
            onkeydown={(e) => {
              if (e.key === 'Enter') commit();
              if (e.key === 'Escape') editing = null;
            }}
          />
        {:else}
          <button
            type="button"
            class="spk"
            style:--hue={spk(k)}
            title={onRename ? 'Rename this speaker' : undefined}
            disabled={!onRename}
            onclick={() => startEdit(k)}><span class="dot"></span>{nameOf(k)}</button
          >
        {/if}
      {/if}
      {#each seg.parts as part, pi (pi)}
        {#if 'pause' in part}
          <span class="gap mono" title={`Pause of ${part.pause} s`}>{part.pause} s</span>
        {:else}
          <span>{part.text} </span>
        {/if}
      {/each}
    </p>
  {/each}
  {#if streaming}<span class="caret" aria-hidden="true"></span>{/if}
</div>

<style>
  .transcript {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    line-height: 1.7;
    user-select: text;
  }
  .tseg {
    margin: 0;
  }
  .spk {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 22px;
    margin-right: var(--s2);
    padding: 0 8px;
    border-radius: var(--r-pill);
    border: 1px solid color-mix(in srgb, var(--hue) 50%, transparent);
    background: color-mix(in srgb, var(--hue) 12%, transparent);
    color: var(--text);
    font-size: var(--fs-12);
    font-weight: 500;
    vertical-align: 1px;
    user-select: none;
  }
  .spk:disabled {
    cursor: default;
  }
  .name-edit {
    display: inline-block;
    width: 140px;
    min-height: 26px;
    height: 26px;
    margin-right: var(--s2);
    font-size: var(--fs-12);
  }
  .gap {
    display: inline-block;
    margin: 0 4px;
    padding: 0 6px;
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-pill);
    font-size: 11px;
    color: var(--text-2);
    line-height: 18px;
    user-select: none;
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    background: var(--listen);
    animation: blink 1s steps(2) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
</style>
