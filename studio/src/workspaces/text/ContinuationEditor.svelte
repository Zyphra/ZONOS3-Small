<script lang="ts">
  import { droptarget, type Material } from '../../lib/material.svelte';
  import { insertAt, type Range } from './doc';

  /**
   * The Text document: a textarea over a mirrored layer that paints the pending continuation in the text-generation
   * hue (with a dashed underline, so it is not color alone). The textarea stays the accessible input; its own text
   * is transparent. The whole editor is text material and the "Transcribe here" drop target.
   */
  let {
    value = $bindable(''),
    pending,
    streaming = false,
    selection = $bindable({ start: 0, end: 0 }),
    docId,
    label,
    placeholder = '',
    describedby,
    onbeforetype,
    ondropmaterial,
  }: {
    value?: string;
    pending: Range | null;
    streaming?: boolean;
    selection?: Range;
    docId?: string;
    label: string;
    placeholder?: string;
    describedby?: string;
    /** Called before the user's edit lands while a continuation is highlighted (typing accepts it). */
    onbeforetype?: () => void;
    ondropmaterial: (m: Material) => void;
  } = $props();

  let ta = $state<HTMLTextAreaElement>();
  let mirror = $state<HTMLDivElement>();
  /** The caret was placed by the user at least once (else insertions go at the end). */
  let placed = false;

  const parts = $derived.by(() => {
    if (!pending) return { before: value, mark: '', after: '' };
    const start = Math.min(pending.start, value.length);
    const end = Math.min(Math.max(pending.end, start), value.length);
    return { before: value.slice(0, start), mark: value.slice(start, end), after: value.slice(end) };
  });

  function track() {
    if (!ta) return;
    placed = true;
    selection = { start: ta.selectionStart, end: ta.selectionEnd };
  }

  function syncScroll() {
    if (mirror && ta) mirror.scrollTop = ta.scrollTop;
  }

  // Follow the stream: keep the end of the document in view while text arrives.
  $effect(() => {
    void value;
    if (!streaming || !ta) return;
    ta.scrollTop = ta.scrollHeight;
    syncScroll();
  });

  /** Inserts `text` at the caret (the end when the caret was never placed), padded with spaces. */
  export function insertAtCaret(text: string) {
    const at = placed ? { start: Math.min(selection.start, value.length), end: Math.min(selection.end, value.length) } : { start: value.length, end: value.length };
    const next = insertAt(value, at, text);
    value = next.text;
    selection = { start: next.caret, end: next.caret };
    queueMicrotask(() => ta?.setSelectionRange(next.caret, next.caret));
  }

  export function focus() {
    ta?.focus();
  }
</script>

<div
  class="ed"
  data-material="text"
  data-doc-id={docId}
  use:droptarget={{ label: 'Transcribe here', accepts: ['clip', 'text'], onDrop: ondropmaterial, disabled: streaming }}
>
  <div class="mirror" bind:this={mirror} aria-hidden="true">{parts.before}{#if parts.mark}<mark class="cont">{parts.mark}</mark>{/if}{parts.after}{'\n '}</div>
  <textarea
    bind:this={ta}
    bind:value
    aria-label={label}
    aria-describedby={describedby}
    aria-busy={streaming}
    readonly={streaming}
    {placeholder}
    spellcheck="true"
    onbeforeinput={() => {
      if (pending && !streaming) onbeforetype?.();
    }}
    oninput={track}
    onselect={track}
    onkeyup={track}
    onpointerup={track}
    onfocus={track}
    onscroll={syncScroll}
  ></textarea>
</div>

<style>
  .ed {
    position: relative;
    height: clamp(300px, 52vh, 620px);
    background: var(--surface);
    border-radius: var(--r-md);
    font-size: var(--fs-16);
  }
  :global([data-theme='light']) .ed {
    box-shadow: var(--shadow-1);
  }
  .mirror,
  textarea {
    margin: 0;
    padding: var(--s4) var(--s5);
    border: 1px solid transparent;
    border-radius: var(--r-md);
    font: inherit;
    font-family: var(--font);
    line-height: 1.75;
    letter-spacing: normal;
    white-space: pre-wrap;
    overflow-wrap: break-word;
    word-break: normal;
    tab-size: 4;
  }
  .mirror {
    position: absolute;
    inset: 0;
    overflow-y: scroll;
    scrollbar-color: transparent transparent;
    color: var(--text);
    pointer-events: none;
  }
  textarea {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    resize: none;
    overflow-y: scroll;
    background: transparent;
    color: transparent;
    caret-color: var(--text);
    border-color: var(--line-strong);
    z-index: 1;
  }
  textarea::placeholder {
    color: var(--text-3);
  }
  textarea::selection {
    background: color-mix(in srgb, var(--brand) 35%, transparent);
    color: transparent;
  }
  .cont {
    color: var(--textgen);
    background: color-mix(in srgb, var(--textgen) 12%, transparent);
    text-decoration: underline dashed color-mix(in srgb, var(--textgen) 70%, transparent);
    text-underline-offset: 4px;
    border-radius: 3px;
  }
  @media (max-width: 759px) {
    .ed {
      height: clamp(240px, 46vh, 480px);
    }
    .mirror,
    textarea {
      padding: var(--s3);
    }
  }
</style>
