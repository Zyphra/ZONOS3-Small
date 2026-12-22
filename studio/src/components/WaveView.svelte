<script lang="ts">
  import type { Pcm } from '../lib/audio/mix';
  import { KIND_HUE } from '../lib/clip-kinds';
  import { clipPcm, getClipMeta } from '../lib/store/clips.svelte';
  import { prefs } from '../lib/store/prefs.svelte';
  import type { Region } from '../lib/store/types';
  import Segmented from './Segmented.svelte';
  import Spectrogram from './Spectrogram.svelte';
  import Waveform from './Waveform.svelte';

  /**
   * A clip's large view with the Wave | Spectrum toggle (remembered per `surface` in prefs.spectrum). Shows the
   * stored peaks until the audio is decoded.
   */
  let {
    clipId,
    surface,
    height = 96,
    position = null,
    onSeek,
    selectable = false,
    selection = $bindable(null),
    hue,
  }: {
    clipId: string;
    surface: string;
    height?: number;
    position?: number | null;
    onSeek?: (t: number) => void;
    selectable?: boolean;
    selection?: Region | null;
    hue?: string;
  } = $props();

  const meta = $derived(getClipMeta(clipId));
  const color = $derived(hue ?? (meta ? KIND_HUE[meta.kind] : 'var(--text-2)'));
  let audio = $state<(Pcm & { id: string }) | null>(null);
  const loaded = $derived(audio?.id === clipId ? audio : null);
  const duration = $derived(loaded ? loaded.pcm.length / loaded.sr : (meta?.duration ?? 0));

  const view = $derived<'wave' | 'spectrum'>(prefs.spectrum[surface] ? 'spectrum' : 'wave');

  $effect(() => {
    const id = clipId;
    let live = true;
    clipPcm(id).then(
      (p) => {
        if (live) audio = { ...p, id };
      },
      () => {
        if (live) audio = null;
      },
    );
    return () => {
      live = false;
    };
  });

  function setView(v: 'wave' | 'spectrum') {
    prefs.spectrum[surface] = v === 'spectrum';
  }

  const onSelect = (r: Region | null) => (selection = r);
</script>

<div class="waveview">
  <div class="toggle">
    <Segmented
      options={[
        { value: 'wave', label: 'Wave' },
        { value: 'spectrum', label: 'Spectrum' },
      ]}
      value={view}
      label="Waveform view"
      onchange={setView}
    />
  </div>
  {#if view === 'spectrum' && loaded}
    <Spectrogram pcm={loaded.pcm} sampleRate={loaded.sr} cacheKey={clipId} {duration} {height} {position} {onSeek} {selectable} {selection} {onSelect} />
  {:else}
    <Waveform
      pcm={loaded?.pcm}
      peaks={loaded ? undefined : meta?.peaks}
      {duration}
      hue={color}
      {height}
      {position}
      {onSeek}
      {selectable}
      {selection}
      {onSelect}
    />
  {/if}
</div>

<style>
  .waveview {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .toggle {
    display: flex;
    justify-content: flex-end;
  }
</style>
