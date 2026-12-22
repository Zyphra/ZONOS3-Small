<script lang="ts">
  import { MARK, MARK_VIEWBOX } from '../lib/brand';

  let { width = 28, label = 'Zonos3' }: { width?: number; label?: string } = $props();
</script>

<svg class="logo" viewBox={MARK_VIEWBOX} width={width} height={(width * 164) / 224} role="img" aria-label={label}>
  {#each MARK as d (d)}
    <path {d} fill="currentColor" />
  {/each}
</svg>

<style>
  .logo {
    color: var(--brand);
    display: block;
    flex: none;
  }
</style>
