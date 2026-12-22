<script lang="ts">
  import { linesFromScript, type DialogueDoc } from '../../lib/dialogue';
  import { parseScript } from '../../lib/text/script';
  import { toast } from '../../lib/toasts.svelte';
  import Modal from '../../components/Modal.svelte';

  /** Paste script: `Name: line` and `[speaker:k] line` rows become lines; unknown names join the cast. */
  let { open = $bindable(false), doc }: { open?: boolean; doc: DialogueDoc } = $props();

  let text = $state('');
  const parsed = $derived(parseScript(text, doc.cast.map((c) => c.name)));
  const newNames = $derived([...new Set(parsed.map((l) => l.name))].filter((n) => !doc.cast.some((c) => c.name.toLowerCase() === n.toLowerCase())));

  function add() {
    if (!parsed.length) return;
    const { cast, lines } = linesFromScript(parsed.map((l) => ({ name: l.name, text: l.text })), doc.cast);
    doc.cast = cast;
    doc.lines.push(...lines);
    toast(`Added ${lines.length} line${lines.length === 1 ? '' : 's'}`, { kind: 'ok' });
    text = '';
    open = false;
  }
</script>

<Modal bind:open title="Paste script" width={600}>
  <div class="paste">
    <label class="field">
      <span class="label">Script</span>
      <textarea
        class="textarea"
        rows="10"
        bind:value={text}
        placeholder={'Harper: Okay, here’s the plan: we leave at seven.\nCallum: Seven? On a Saturday?\n[speaker:1] I know, I know.'}
      ></textarea>
    </label>
    <p class="small muted" aria-live="polite">
      {#if parsed.length}
        {parsed.length} line{parsed.length === 1 ? '' : 's'}{newNames.length ? ` · new speakers: ${newNames.join(', ')}` : ''}
      {:else}
        One line per row, as “Name: line” or “[speaker:k] line”.
      {/if}
    </p>
  </div>
  {#snippet footer()}
    <button type="button" class="btn" onclick={() => (open = false)}>Cancel</button>
    <button type="button" class="btn btn-primary" disabled={!parsed.length} onclick={add}>Add lines</button>
  {/snippet}
</Modal>

<style>
  .paste {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
  }
  .paste p {
    margin: 0;
  }
</style>
