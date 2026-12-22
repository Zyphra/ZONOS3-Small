<script lang="ts">
  import { isCustom, VARIATION_CAPTION, VARIATION_LABEL, type Sampling, type Variation, type VariationState } from '../lib/variation';
  import Segmented, { type SegOption } from './Segmented.svelte';

  /**
   * The Variation preset (Steady / Balanced / Adventurous) and its mono caption. When raw sliders are set the state is
   * "Custom": no preset is selected and a non-clickable Custom label shows; picking a preset clears the sliders.
   */
  let {
    variation = $bindable('balanced'),
    sampling = $bindable({}),
  }: { variation?: VariationState; sampling?: Sampling } = $props();

  const OPTIONS: SegOption<Variation>[] = (['steady', 'balanced', 'adventurous'] as const).map((v) => ({
    value: v,
    label: VARIATION_LABEL[v],
    title: VARIATION_CAPTION[v],
  }));

  const custom = $derived(isCustom(sampling));
  const shown = $derived<Variation | null>(custom ? null : variation === 'custom' ? 'balanced' : variation);

  function fmt(v: number): string {
    return String(Math.round(v * 100) / 100);
  }

  const customCaption = $derived(
    [
      sampling.temperature != null && `T ${fmt(sampling.temperature)}`,
      sampling.top_p != null && `p ${fmt(sampling.top_p)}`,
      sampling.top_k != null && `k ${sampling.top_k}`,
      sampling.repetition_penalty != null && `rep ${fmt(sampling.repetition_penalty)}`,
    ]
      .filter(Boolean)
      .join(' · '),
  );

  function pick(v: Variation) {
    variation = v;
    sampling = {};
  }
</script>

<div class="variation">
  <div class="row">
    <span class="label" aria-hidden="true">Variation</span>
    <Segmented options={OPTIONS} value={shown} label="Variation" onchange={pick} />
    {#if custom}
      <span class="badge plain" data-testid="variation-custom">Custom</span>
    {/if}
  </div>
  <span class="caption mono faint">{custom ? customCaption : VARIATION_CAPTION[shown ?? 'balanced']}</span>
</div>

<style>
  .variation {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
  }
  .row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .caption {
    font-size: var(--fs-12);
  }
</style>
