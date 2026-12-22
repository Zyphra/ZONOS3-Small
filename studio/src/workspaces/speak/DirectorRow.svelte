<script lang="ts">
  import { Plus } from '@lucide/svelte';
  import { MAX_NOTE_CHARS, NOTE_CHIPS, NOTE_TEXT } from '../../lib/director';

  /** Director's notes on a take: a chip (or free text from "+ Note") makes 3 new takes with the note added. */
  let { takeLabel, disabled = false, ondirect }: { takeLabel: string; disabled?: boolean; ondirect: (note: string) => void } = $props();

  let writing = $state(false);
  let text = $state('');

  function submit(e: SubmitEvent) {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    ondirect(t);
    text = '';
    writing = false;
  }

  function focusOnMount(node: HTMLInputElement) {
    node.focus();
  }
</script>

<div class="direct" role="group" aria-label={`Director's notes for take ${takeLabel}`}>
  <span class="lead" aria-hidden="true">Direct</span>
  {#each NOTE_CHIPS as chip (chip)}
    <button type="button" class="chip" {disabled} title={NOTE_TEXT[chip]} onclick={() => ondirect(chip)}>{chip}</button>
  {/each}
  {#if writing}
    <form class="note" onsubmit={submit}>
      <input
        class="input"
        aria-label={`Note for take ${takeLabel}`}
        placeholder="e.g. Stress the word plan"
        maxlength={MAX_NOTE_CHARS}
        bind:value={text}
        use:focusOnMount
        onkeydown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            writing = false;
          }
        }}
      />
      <button type="submit" class="btn sm" disabled={disabled || !text.trim()}>Add note</button>
    </form>
  {:else}
    <button type="button" class="chip" {disabled} onclick={() => (writing = true)}><Plus size={14} strokeWidth={1.75} />Note</button>
  {/if}
</div>

<style>
  .direct {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }
  .lead {
    font-size: var(--fs-13);
    font-weight: 500;
    color: var(--text-2);
    min-width: 44px;
  }
  .note {
    display: flex;
    gap: var(--s2);
    flex: 1 1 260px;
  }
  .note .input {
    flex: 1;
    min-width: 0;
    height: 32px;
  }
</style>
