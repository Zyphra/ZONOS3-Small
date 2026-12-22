<script lang="ts">
  import { media } from '../lib/media.svelte';
  import { results } from '../lib/results.svelte';
  import InstrumentPopover from './InstrumentPopover.svelte';
  import ResultCard from './ResultCard.svelte';

  /**
   * Host for instrument runs (mounted once by App): the asks popover, and the ResultCards. A card sits under the
   * control that invoked it; cards without one stack in a bottom-right panel; on phone every card is a bottom sheet.
   */
  const anchored = (a: HTMLElement | null) => !media.phone && !!a?.isConnected;
  const docked = $derived(results.cards.filter((c) => !anchored(c.anchor)));
</script>

{#if results.asking}
  {#key results.asking.id}
    <InstrumentPopover request={results.asking} />
  {/key}
{/if}

{#each results.cards as card (card.id)}
  {#if anchored(card.anchor)}
    <ResultCard {card} placement="anchored" />
  {/if}
{/each}

{#if docked.length}
  <div class="dock" class:sheet={media.phone}>
    {#each docked as card (card.id)}
      <ResultCard {card} placement={media.phone ? 'sheet' : 'panel'} />
    {/each}
  </div>
{/if}

<style>
  .dock {
    position: fixed;
    right: var(--s4);
    bottom: calc(56px + var(--s4));
    z-index: 55;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: var(--s2);
    pointer-events: none;
  }
  .dock > :global(*) {
    pointer-events: auto;
  }
  .dock.sheet {
    left: 0;
    right: 0;
    bottom: calc(104px + env(safe-area-inset-bottom));
    align-items: stretch;
  }
</style>
