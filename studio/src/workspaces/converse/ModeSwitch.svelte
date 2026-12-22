<script lang="ts">
  import Segmented from '../../components/Segmented.svelte';
  import { go } from '../../app/nav';

  /** The Converse header switch between the Assistant (#/converse) and the Interpreter (#/converse/interpreter). */
  let { current }: { current: 'assistant' | 'interpreter' } = $props();

  const OPTIONS = [
    { value: 'assistant' as const, label: 'Assistant' },
    { value: 'interpreter' as const, label: 'Interpreter' },
  ];
</script>

<Segmented
  options={OPTIONS}
  value={current}
  label="Converse mode"
  onchange={(v) => go(v === 'assistant' ? '/converse' : '/converse/interpreter')}
/>
