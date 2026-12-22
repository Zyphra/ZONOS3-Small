<script lang="ts">
  import { Copy } from '@lucide/svelte';
  import { server } from '../../lib/api/health.svelte';
  import { reportError } from '../../lib/errors';
  import { toast } from '../../lib/toasts.svelte';

  /** Shown when the server has none of the starter voices: the seed command for this upstream, with Copy. */
  const command = $derived(`node studio/scripts/seed-voices.mjs --upstream ${server.upstream ?? '<upstream>'}`);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      toast('Command copied');
    } catch (err) {
      reportError(err);
    }
  }
</script>

<div class="panel not-installed">
  <p class="title">Starter voices aren't installed on this server.</p>
  <p class="small muted">Register them once from a machine that can reach it:</p>
  <div class="cmd">
    <code class="mono">{command}</code>
    <button type="button" class="btn sm" onclick={copy} aria-label="Copy the seed command">
      <Copy size={16} strokeWidth={1.75} />
      Copy
    </button>
  </div>
</div>

<style>
  .not-installed {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding: var(--s4) var(--s5);
  }
  p {
    margin: 0;
  }
  .title {
    font-weight: 500;
  }
  .cmd {
    display: flex;
    align-items: center;
    gap: var(--s3);
  }
  code {
    flex: 1;
    min-width: 0;
    padding: var(--s2) var(--s3);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-xs);
    background: var(--bg);
    font-size: var(--fs-13);
    overflow-wrap: anywhere;
    user-select: all;
  }
  @media (max-width: 759px) {
    .cmd {
      flex-direction: column;
      align-items: stretch;
    }
    .cmd :global(.btn.sm) {
      height: 44px;
    }
  }
</style>
