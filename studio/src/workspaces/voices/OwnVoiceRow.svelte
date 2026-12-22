<script lang="ts">
  import { Copy, Trash2 } from '@lucide/svelte';
  import VoicePreviewButton from '../../components/VoicePreviewButton.svelte';
  import { reportError } from '../../lib/errors';
  import { openSpeak } from '../../lib/handoff.svelte';
  import { toast } from '../../lib/toasts.svelte';
  import type { VoiceEntry } from '../../lib/voices.svelte';
  import { madeLabel } from './logic';

  /** A voice of your own: name, length, description and age, with Preview, Use in Speak, Copy name and Delete. */
  let { voice, ondelete }: { voice: VoiceEntry; ondelete: (v: VoiceEntry) => void } = $props();

  async function copyName() {
    try {
      await navigator.clipboard.writeText(voice.name);
      toast(`Copied “${voice.name}”`);
    } catch (err) {
      reportError(err);
    }
  }
</script>

<li class="row panel" data-voice={voice.name}>
  <span class="dot" style:background={`var(--spk-${voice.hue + 1})`} aria-hidden="true"></span>
  <div class="info">
    <span class="name">{voice.name}</span>
    <span class="meta small muted">
      <span class="mono">{voice.durationS.toFixed(1)} s</span>{` · ${[voice.description, madeLabel(voice.created)].filter(Boolean).join(' · ')}`}
    </span>
  </div>
  <div class="actions">
    <VoicePreviewButton {voice} />
    <button type="button" class="btn sm" onclick={() => openSpeak({ voiceRefs: [{ kind: 'registered', name: voice.name }] })}>
      Use in Speak
    </button>
    <button type="button" class="btn sm" onclick={copyName} aria-label={`Copy name ${voice.name}`}>
      <Copy size={16} strokeWidth={1.75} />
      Copy name
    </button>
    <button type="button" class="btn btn-danger sm" onclick={() => ondelete(voice)} aria-label={`Delete ${voice.name}`}>
      <Trash2 size={16} strokeWidth={1.75} />
      Delete
    </button>
  </div>
</li>

<style>
  .row {
    display: flex;
    align-items: center;
    gap: var(--s3);
    padding: var(--s3) var(--s4);
  }
  .dot {
    flex: none;
  }
  .info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
  .name {
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  .meta {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }
  @media (max-width: 759px) {
    .row {
      flex-wrap: wrap;
    }
    .actions {
      width: 100%;
    }
    .actions :global(.btn.sm),
    .actions :global(.icon-btn.sm) {
      height: 44px;
      min-width: 44px;
    }
  }
</style>
