<script lang="ts">
  import { AUDIO_DEFAULTS, isCustom, type Sampling, type VariationState } from '../lib/variation';
  import Segmented from './Segmented.svelte';
  import Slider from './Slider.svelte';
  import VariationControl from './VariationControl.svelte';

  /**
   * Sampling for a workspace. Audio: the Variation preset, then an Advanced section with the raw sliders (each sent
   * only once moved, which makes the state Custom), the seed mode and Max length. Text: the Advanced sliders alone.
   */
  let {
    kind,
    variation = $bindable('balanced'),
    sampling = $bindable({}),
    seedMode = $bindable('random'),
    lockedSeed = $bindable(null),
    maxSeconds = $bindable(null),
    showSeed = true,
    showMaxSeconds = false,
  }: {
    kind: 'audio' | 'text';
    variation?: VariationState;
    sampling?: Sampling;
    seedMode?: 'random' | 'locked';
    lockedSeed?: number | null;
    maxSeconds?: number | null;
    showSeed?: boolean;
    showMaxSeconds?: boolean;
  } = $props();

  type Key = keyof Sampling;
  interface Spec {
    key: Key;
    label: string;
    min: number;
    max: number;
    step: number;
  }

  const AUDIO: Spec[] = [
    { key: 'temperature', label: 'Temperature', min: 0, max: 1.5, step: 0.01 },
    { key: 'top_p', label: 'Top-p', min: 0.05, max: 1, step: 0.01 },
    { key: 'top_k', label: 'Top-k', min: 1, max: 200, step: 1 },
    { key: 'repetition_penalty', label: 'Repetition penalty', min: 1, max: 3, step: 0.05 },
  ];
  const TEXT: Spec[] = [
    { key: 'temperature', label: 'Temperature', min: 0, max: 2, step: 0.01 },
    { key: 'top_p', label: 'Top-p', min: 0.05, max: 1, step: 0.01 },
    { key: 'top_k', label: 'Top-k', min: 1, max: 200, step: 1 },
    { key: 'repetition_penalty', label: 'Repetition penalty', min: 1, max: 2, step: 0.05 },
  ];
  const specs = $derived(kind === 'audio' ? AUDIO : TEXT);
  const custom = $derived(isCustom(sampling));
  const seedId = `seed-${Math.random().toString(36).slice(2, 9)}`;
  const maxId = `max-${Math.random().toString(36).slice(2, 9)}`;

  function fmt(v: number): string {
    return String(Math.round(v * 100) / 100);
  }

  function setValue(key: Key, v: number | null) {
    const next: Sampling = { ...sampling };
    if (v == null) delete next[key];
    else next[key] = v;
    sampling = next;
    if (kind !== 'audio') return;
    if (isCustom(next)) variation = 'custom';
    else if (variation === 'custom') variation = 'balanced';
  }

  function resetAll() {
    sampling = {};
    if (kind === 'audio') variation = 'balanced';
  }

  function setSeedMode(m: 'random' | 'locked') {
    seedMode = m;
    if (m === 'locked' && lockedSeed == null) lockedSeed = Math.floor(Math.random() * 2 ** 31);
  }

  function onSeedInput(e: Event) {
    const raw = (e.currentTarget as HTMLInputElement).value;
    const n = Math.floor(Number(raw));
    lockedSeed = raw === '' || !Number.isFinite(n) ? null : Math.max(0, n);
  }

  function onMaxInput(e: Event) {
    const raw = (e.currentTarget as HTMLInputElement).value;
    const n = Number(raw);
    maxSeconds = raw === '' || !Number.isFinite(n) || n <= 0 ? null : n;
  }
</script>

<div class="sampling">
  {#if kind === 'audio'}
    <VariationControl bind:variation bind:sampling />
  {/if}
  <details class="advanced">
    <summary>{kind === 'audio' && showSeed ? 'Advanced: sampling, seed' : 'Advanced: sampling'}</summary>
    <div class="body">
      <div class="sliders">
        {#each specs as s (s.key)}
          <Slider
            label={s.label}
            min={s.min}
            max={s.max}
            step={s.step}
            format={s.key === 'top_k' ? (v) => String(Math.round(v)) : fmt}
            defaultValue={kind === 'audio' ? AUDIO_DEFAULTS[s.key] : undefined}
            bind:value={() => sampling[s.key] ?? null, (v) => setValue(s.key, v)}
          />
        {/each}
      </div>
      <div class="row foot">
        <span class="faint small">
          {custom ? 'Custom: exactly these values are sent.' : 'Untouched sliders send nothing: the server defaults apply.'}
        </span>
        <button type="button" class="btn btn-ghost sm" disabled={!custom} onclick={resetAll}>Reset</button>
      </div>
      {#if kind === 'audio' && showSeed}
        <div class="row seed">
          <Segmented
            label="Seed"
            options={[
              { value: 'random', label: 'New seed each time' },
              { value: 'locked', label: 'Locked' },
            ]}
            value={seedMode}
            onchange={setSeedMode}
          />
          {#if seedMode === 'locked'}
            <label class="sr-only" for={seedId}>Locked seed</label>
            <input id={seedId} class="input mono seed-input" type="number" min="0" step="1" value={lockedSeed ?? ''} oninput={onSeedInput} />
          {/if}
        </div>
      {/if}
      {#if kind === 'audio' && showMaxSeconds}
        <div class="field max">
          <label class="label" for={maxId}>Max length (s)</label>
          <input
            id={maxId}
            class="input mono"
            type="number"
            min="1"
            max="300"
            step="1"
            placeholder="Automatic"
            value={maxSeconds ?? ''}
            oninput={onMaxInput}
          />
        </div>
      {/if}
    </div>
  </details>
</div>

<style>
  .sampling {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
  }
  summary {
    cursor: pointer;
    color: var(--text-2);
    font-size: var(--fs-14);
    width: fit-content;
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding-top: var(--s3);
  }
  .sliders {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
    gap: var(--s3) var(--s5);
  }
  .row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .foot {
    justify-content: space-between;
  }
  .seed-input {
    width: 140px;
  }
  .max {
    max-width: 200px;
  }
</style>
