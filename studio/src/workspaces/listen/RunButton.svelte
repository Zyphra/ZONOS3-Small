<script lang="ts">
  import { server, statusLabel } from '../../lib/api/health.svelte';
  import Tooltip from '../../components/Tooltip.svelte';

  /** A model action button: disabled with the server state as its tooltip while the server is not ready. */
  let {
    label,
    busyLabel,
    busy = false,
    primary = false,
    small = false,
    onclick,
  }: { label: string; busyLabel?: string; busy?: boolean; primary?: boolean; small?: boolean; onclick: (e: MouseEvent) => void } = $props();

  const ready = $derived(server.status === 'ready');
</script>

<Tooltip text={ready ? '' : statusLabel()}>
  <button type="button" class="btn" class:btn-primary={primary} class:sm={small} disabled={!ready || busy} aria-busy={busy} {onclick}>
    {busy && busyLabel ? busyLabel : label}
  </button>
</Tooltip>
