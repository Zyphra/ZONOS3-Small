<script lang="ts">
  import Tooltip from '../../components/Tooltip.svelte';
  import VoicePreviewButton from '../../components/VoicePreviewButton.svelte';
  import { openSpeak } from '../../lib/handoff.svelte';
  import { ageLabel, languageLabel, type VoiceEntry } from '../../lib/voices.svelte';
  import { TAG_TEXT } from './logic';

  /** A starter voice: display name, "English · native · F · 30s", blurb, tag chips, Preview and Use in Speak. */
  let { voice }: { voice: VoiceEntry } = $props();

  const uid = Math.random().toString(36).slice(2, 9);
</script>

<li class="card panel" data-voice={voice.name} aria-labelledby={`sc-${uid}`}>
  <h3 id={`sc-${uid}`}>
    <span class="dot" style:background={`var(--spk-${voice.hue + 1})`} aria-hidden="true"></span>
    {voice.display}
  </h3>
  <p class="meta small muted">
    {[voice.lang ? languageLabel(voice.lang) : '', ageLabel(voice)].filter(Boolean).join(' · ')}
  </p>
  <p class="blurb">{voice.blurb}</p>
  {#if voice.tags.length}
    <div class="tags">
      {#each voice.tags as t (t)}
        <Tooltip text={TAG_TEXT[t].tip}>
          <span class="chip">{TAG_TEXT[t].label}<span class="sr-only">: {TAG_TEXT[t].tip}</span></span>
        </Tooltip>
      {/each}
    </div>
  {/if}
  <div class="actions">
    <VoicePreviewButton {voice} />
    <button type="button" class="btn sm" onclick={() => openSpeak({ voiceRefs: [{ kind: 'registered', name: voice.name }] })}>
      Use in Speak
    </button>
  </div>
</li>

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
    padding: var(--s4);
    min-width: 0;
  }
  h3 {
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin: 0;
    font-size: var(--fs-20);
  }
  p {
    margin: 0;
  }
  .blurb {
    color: var(--text-2);
    flex: 1;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s1);
    margin-top: var(--s1);
  }
  .tags .chip {
    cursor: default;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin-top: var(--s2);
  }
  @media (max-width: 759px) {
    .actions :global(.btn.sm),
    .actions :global(.icon-btn.sm) {
      height: 44px;
      min-width: 44px;
    }
  }
</style>
