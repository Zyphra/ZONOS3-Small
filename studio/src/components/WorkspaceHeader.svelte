<script lang="ts">
  import type { Snippet } from 'svelte';

  let { title, description, actions }: { title: string; description: string; actions?: Snippet } = $props();
</script>

<header class="ws-head">
  <div>
    <h1>{title}</h1>
    <p>{description}</p>
  </div>
  {#if actions}
    <div class="actions">{@render actions()}</div>
  {/if}
</header>
