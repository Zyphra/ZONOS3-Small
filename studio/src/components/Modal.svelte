<script lang="ts">
  import type { Snippet } from 'svelte';
  import { X } from '@lucide/svelte';

  /** Native <dialog> shown modally. Escape and a click on the backdrop close it; on phone it is a full-screen sheet. */
  let {
    open = $bindable(false),
    title,
    width = 560,
    onclose,
    children,
    footer,
  }: {
    open?: boolean;
    title: string;
    width?: number;
    onclose?: () => void;
    children: Snippet;
    footer?: Snippet;
  } = $props();

  let dlg = $state<HTMLDialogElement>();

  $effect(() => {
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  });

  function close() {
    open = false;
    onclose?.();
  }

  function onclick(e: MouseEvent) {
    if (e.target === dlg) close();
  }
</script>

<dialog bind:this={dlg} class="dialog pop" style:max-width={`${width}px`} aria-label={title} onclose={() => open && close()} {onclick}>
  {#if open}
    <header>
      <h2>{title}</h2>
      <button type="button" class="icon-btn" aria-label="Close" onclick={close}><X size={18} strokeWidth={1.75} /></button>
    </header>
    <div class="body">{@render children()}</div>
    {#if footer}
      <footer>{@render footer()}</footer>
    {/if}
  {/if}
</dialog>

<style>
  dialog {
    width: calc(100vw - 32px);
    max-height: calc(100dvh - 48px);
    padding: 0;
    color: var(--text);
    border-radius: var(--r-lg);
  }
  dialog::backdrop {
    background: var(--backdrop);
  }
  dialog[open] {
    display: flex;
    flex-direction: column;
    animation: enter var(--t) var(--ease) both;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s3);
    padding: var(--s4) var(--s4) var(--s2) var(--s5);
  }
  .body {
    padding: var(--s2) var(--s5) var(--s5);
    overflow: auto;
    min-height: 0;
    flex: 1;
  }
  footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--s2);
    padding: var(--s3) var(--s5) var(--s5);
  }
</style>
