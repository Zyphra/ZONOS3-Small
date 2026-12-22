<script lang="ts">
  import { Check, CircleAlert, TriangleAlert } from '@lucide/svelte';

  /** "WER 3.2%" / "CER 1.0%": ≤5% ok, ≤15% warn, else bad (icon + text, not color alone). */
  let { rate, unit }: { rate: number; unit: 'WER' | 'CER' } = $props();

  const pct = $derived(rate * 100);
  const level = $derived(pct <= 5 ? 'ok' : pct <= 15 ? 'warn' : 'bad');
</script>

<span class="badge {level}" title={`${unit === 'WER' ? 'Word' : 'Character'} error rate against the script`}>
  {#if level === 'ok'}<Check size={11} strokeWidth={2.5} />{:else if level === 'warn'}<TriangleAlert size={11} strokeWidth={2.5} />{:else}<CircleAlert
      size={11}
      strokeWidth={2.5}
    />{/if}
  {unit}
  {pct.toFixed(1)}%
</span>
