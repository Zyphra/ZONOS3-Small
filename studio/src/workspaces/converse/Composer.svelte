<script lang="ts">
  import { Paperclip, Plus, X } from '@lucide/svelte';
  import ClipChooser from '../../components/ClipChooser.svelte';
  import Tooltip from '../../components/Tooltip.svelte';
  import { droptarget, type Material } from '../../lib/material.svelte';
  import { getClipMeta } from '../../lib/store/clips.svelte';

  /**
   * The Converse composer, always shown: a message and clips attached to the next turn (+, or drop a clip: "Attach";
   * dropped text is inserted). Enter sends, Shift+Enter starts a new line.
   */
  let {
    disabledReason = '',
    placeholder = 'Type a message, or drop a clip to attach it',
    onsend,
  }: { disabledReason?: string; placeholder?: string; onsend: (text: string, clipIds: string[]) => void } = $props();

  let text = $state('');
  let attached = $state<string[]>([]);
  let choosing = $state(false);
  let field = $state<HTMLTextAreaElement>();

  const canSend = $derived(!disabledReason && (!!text.trim() || attached.length > 0));

  /** Sends what is composed; returns whether there was anything to send. */
  export function send(): boolean {
    if (!canSend) return false;
    onsend(text, attached);
    text = '';
    attached = [];
    return true;
  }

  function attach(id: string) {
    if (!attached.includes(id)) attached.push(id);
  }

  function onDrop(m: Material) {
    if (m.kind === 'clip') return attach(m.clipId);
    const el = field;
    if (!el) {
      text += m.text;
      return;
    }
    const at = document.activeElement === el ? el.selectionStart : text.length;
    text = text.slice(0, at) + m.text + text.slice(at);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.isComposing) {
      e.preventDefault();
      send();
    }
  }
</script>

<div class="composer" use:droptarget={{ label: 'Attach', accepts: ['clip', 'text'], onDrop }}>
  {#if attached.length}
    <ul class="attached" aria-label="Attached clips">
      {#each attached as id (id)}
        <li class="chip">
          <Paperclip size={14} strokeWidth={1.75} />
          {getClipMeta(id)?.name ?? 'Clip'}
          <button type="button" class="x" aria-label={`Remove ${getClipMeta(id)?.name ?? 'clip'}`} onclick={() => (attached = attached.filter((a) => a !== id))}>
            <X size={14} strokeWidth={1.75} />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
  <div class="row">
    <button type="button" class="icon-btn" aria-label="Attach a clip" onclick={() => (choosing = true)}><Plus size={18} strokeWidth={1.75} /></button>
    <label class="sr-only" for="cv-compose">Message</label>
    <textarea id="cv-compose" class="textarea grow" rows="1" bind:this={field} bind:value={text} {placeholder} {onkeydown}></textarea>
    <Tooltip text={disabledReason}>
      <button type="button" class="btn" disabled={!canSend} onclick={send}>Send</button>
    </Tooltip>
  </div>
</div>

<ClipChooser bind:open={choosing} title="Attach a clip" onpick={attach} />

<style>
  .composer {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .row {
    display: flex;
    align-items: flex-end;
    gap: var(--s2);
  }
  textarea {
    resize: none;
    min-height: 40px;
    max-height: 160px;
    field-sizing: content;
  }
  .attached {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .x {
    display: inline-flex;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-2);
  }
</style>
