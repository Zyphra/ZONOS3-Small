<script lang="ts">
  import { Play, Square } from '@lucide/svelte';
  import { now, stop } from '../lib/audio/transport.svelte';
  import { reportError } from '../lib/errors';
  import { previewLabel, previewVoice } from '../lib/preview';
  import type { VoiceEntry } from '../lib/voices.svelte';

  /** Plays (or stops) a voice's Preview: the first sentence of its reference transcript, in that voice. */
  let { voice, tabindex }: { voice: VoiceEntry; tabindex?: number } = $props();

  const label = $derived(previewLabel(voice));
  const active = $derived(now.label === label && (now.playing || now.streaming));

  function onclick(e: MouseEvent) {
    e.stopPropagation();
    if (active) {
      stop();
      return;
    }
    previewVoice(voice).catch((err: unknown) => reportError(err, () => onclick(e)));
  }
</script>

<button
  type="button"
  class="icon-btn sm"
  {tabindex}
  aria-label={active ? `Stop preview of ${voice.display}` : `Preview ${voice.display}`}
  title={active ? 'Stop preview' : 'Preview'}
  {onclick}
>
  {#if active}
    <Square size={14} strokeWidth={1.75} />
  {:else}
    <Play size={14} strokeWidth={1.75} />
  {/if}
</button>
