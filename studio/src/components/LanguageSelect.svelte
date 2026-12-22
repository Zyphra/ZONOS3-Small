<script lang="ts">
  import { LANGUAGES } from '../lib/languages';

  /** One of the 33 translation languages, by English name (what the server receives). */
  let {
    value = $bindable('French'),
    label = 'Language',
    showLabel = false,
    onchange,
  }: { value?: string; label?: string; showLabel?: boolean; onchange?: (v: string) => void } = $props();

  const id = `lang-${Math.random().toString(36).slice(2, 9)}`;
</script>

<div class="field">
  <label class={showLabel ? 'label' : 'sr-only'} for={id}>{label}</label>
  <select {id} class="select" bind:value onchange={() => onchange?.(value)}>
    {#each LANGUAGES as l (l)}
      <option value={l}>{l}</option>
    {/each}
  </select>
</div>
