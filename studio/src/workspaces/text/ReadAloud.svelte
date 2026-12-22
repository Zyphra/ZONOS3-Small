<script lang="ts">
  import { ChevronDown, Volume2 } from '@lucide/svelte';
  import type { VoiceRef } from '../../lib/api/voice-ref';
  import Popover from '../../components/Popover.svelte';
  import Segmented from '../../components/Segmented.svelte';
  import Tooltip from '../../components/Tooltip.svelte';
  import VoicePicker from '../../components/VoicePicker.svelte';
  import type { ReadScope } from './doc';

  /** "Read aloud ▾": a popover with Selection | Whole document, the voice (single) and Read. */
  let {
    refs = $bindable(),
    scope = $bindable(),
    hasSelection,
    hasText,
    disabledReason,
    busy = false,
    onread,
  }: {
    refs: VoiceRef[];
    scope: ReadScope;
    hasSelection: boolean;
    hasText: boolean;
    /** Set when the server is not ready: Read is disabled with this tooltip. */
    disabledReason: string | null;
    busy?: boolean;
    onread: (scope: ReadScope) => void;
  } = $props();

  let open = $state(false);
  let anchor = $state<HTMLButtonElement>();

  const effectiveScope = $derived<ReadScope>(scope === 'selection' && hasSelection ? 'selection' : 'document');
  const scopes = $derived([
    { value: 'selection' as const, label: 'Selection', disabled: !hasSelection, title: hasSelection ? undefined : 'Select text in the editor first' },
    { value: 'document' as const, label: 'Whole document' },
  ]);

  function toggle() {
    if (!open) scope = hasSelection ? 'selection' : 'document';
    open = !open;
  }

  function read() {
    open = false;
    onread(effectiveScope);
  }
</script>

<button bind:this={anchor} type="button" class="btn" aria-haspopup="dialog" aria-expanded={open} onclick={toggle}>
  <Volume2 size={18} strokeWidth={1.75} />Read aloud<ChevronDown size={16} strokeWidth={1.75} />
</button>

<Popover bind:open {anchor} placement="bottom-end" width={340} label="Read aloud">
  <div class="ra stack">
    <h2 class="title">Read aloud</h2>
    <Segmented options={scopes} value={effectiveScope} label="What to read" onchange={(v) => (scope = v)} />
    <VoicePicker bind:refs single label="Voice" />
    <p class="faint small">Long text is read in parts and joined into one clip.</p>
    <div class="row end">
      {#if disabledReason}
        <Tooltip text={disabledReason}><button type="button" class="btn" disabled>Read</button></Tooltip>
      {:else}
        <button type="button" class="btn" disabled={!hasText || busy} onclick={read}>{busy ? 'Reading…' : 'Read'}</button>
      {/if}
    </div>
  </div>
</Popover>

<style>
  .ra {
    padding: var(--s3);
    gap: var(--s3);
  }
  .title {
    margin: 0;
    font-size: var(--fs-16);
    font-weight: 500;
    letter-spacing: 0;
  }
  .end {
    justify-content: flex-end;
  }
  p {
    margin: 0;
  }
</style>
