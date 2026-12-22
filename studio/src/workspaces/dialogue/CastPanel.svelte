<script lang="ts">
  import { Plus, X } from '@lucide/svelte';
  import type { VoiceRef } from '../../lib/api/voice-ref';
  import { castMember, type CastMember, type DialogueDoc } from '../../lib/dialogue';
  import { findVoice } from '../../lib/voices.svelte';
  import VoicePicker from '../../components/VoicePicker.svelte';

  /**
   * The cast: one row per speaker with its color, name and voice. Picking a starter voice for a member still named
   * "Speaker k" renames it to the voice's display name. A voice change marks that member's rendered lines "Changed".
   */
  let { doc }: { doc: DialogueDoc } = $props();

  const UNNAMED = /^Speaker \d+$/;

  function markStale(castId: string) {
    for (const l of doc.lines) if (l.castId === castId && l.keeperClipId) l.stale = true;
  }

  function setVoice(m: CastMember, refs: VoiceRef[]) {
    const voice = refs[0] ?? { kind: 'default' };
    if (JSON.stringify(voice) === JSON.stringify(m.voice)) return;
    m.voice = voice;
    const starter = voice.kind === 'registered' ? findVoice(voice.name) : undefined;
    if (starter?.starter && UNNAMED.test(m.name)) m.name = starter.display;
    markStale(m.id);
  }

  function add() {
    const used = new Set(doc.cast.map((c) => c.hue));
    const hue = [0, 1, 2, 3, 4, 5].find((h) => !used.has(h)) ?? doc.cast.length % 6;
    doc.cast.push(castMember(`Speaker ${doc.cast.length + 1}`, { kind: 'default' }, hue));
  }

  function remove(m: CastMember) {
    const rest = doc.cast.filter((c) => c.id !== m.id);
    if (!rest.length) return;
    for (const l of doc.lines) {
      if (l.castId !== m.id) continue;
      l.castId = rest[0].id;
      if (l.keeperClipId) l.stale = true;
    }
    doc.cast = rest;
  }
</script>

<section class="cast" aria-labelledby="cast-head">
  <h2 id="cast-head" class="label">Cast</h2>
  <ul class="members">
    {#each doc.cast as m, i (m.id)}
      <li class="member" data-testid="cast-member">
        <span class="dot" style:background={`var(--spk-${m.hue + 1})`} aria-hidden="true"></span>
        <input class="input name" aria-label={`Name of speaker ${i + 1}`} bind:value={m.name} maxlength="40" />
        <VoicePicker single refs={[m.voice]} label={`Voice of ${m.name || `speaker ${i + 1}`}`} onchange={(refs) => setVoice(m, refs)} />
        {#if doc.cast.length > 1}
          <button type="button" class="icon-btn sm" aria-label={`Remove ${m.name || `speaker ${i + 1}`} from the cast`} onclick={() => remove(m)}>
            <X size={16} strokeWidth={1.75} />
          </button>
        {/if}
      </li>
    {/each}
    <li>
      <button type="button" class="btn" onclick={add}><Plus size={18} strokeWidth={1.75} /> Add speaker</button>
    </li>
  </ul>
</section>

<style>
  .cast {
    display: flex;
    align-items: flex-start;
    gap: var(--s3);
  }
  .cast h2 {
    margin: 10px 0 0;
    min-width: 40px;
  }
  .members {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .member {
    display: flex;
    align-items: center;
    gap: var(--s2);
    padding: var(--s1) var(--s2);
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: var(--surface);
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    flex: none;
  }
  .name {
    width: 120px;
    font-weight: 500;
  }
  @media (max-width: 759px) {
    .cast {
      flex-direction: column;
    }
    .members,
    .member {
      width: 100%;
    }
    .member {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
    }
    .name {
      width: 100%;
    }
    .member > :global(.voice-picker) {
      grid-column: 1 / -1;
      grid-row: 2;
    }
  }
</style>
