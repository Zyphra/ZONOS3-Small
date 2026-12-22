<script lang="ts">
  import { voiceLabel } from '../../lib/api/voice-ref';
  import { noteText } from '../../lib/director';
  import { childGenerations, summary, type Generation } from '../../lib/speak';
  import GenerationView from './GenerationView.svelte';
  import GridView from './GridView.svelte';
  import TakeCard from './TakeCard.svelte';

  /**
   * One generation: its header (params summary, or the director's note for a nested one) and its takes. Generations
   * made from a take by a director's note sit indented under that take, with a connector.
   */
  let { gen, all, ready, nested = false }: { gen: Generation; all: Generation[]; ready: boolean; nested?: boolean } = $props();

  const voiceName = $derived(voiceLabel(gen.params.voiceRefs.find((r) => r.kind !== 'default') ?? { kind: 'default' }));
  const parentLabel = $derived.by(() => {
    if (!gen.parentTakeId) return '';
    for (const g of all) {
      const t = g.takes.find((x) => x.clipId === gen.parentTakeId);
      if (t) return t.label;
    }
    return '';
  });
</script>

<section class="gen" class:nested aria-label={nested ? `Note "${gen.note}" from take ${parentLabel}` : summary(gen, voiceName)}>
  {#if nested}
    <header class="head">
      <span class="chip on note">{gen.note}</span>
      <span class="small muted">from {parentLabel} · instructions + '{noteText(gen.note ?? '')}'</span>
    </header>
  {:else}
    <header class="head small muted">{summary(gen, voiceName)}</header>
  {/if}
  {#if gen.kind === 'grid'}
    <GridView {gen} />
  {:else}
    <div class="takes">
      {#each gen.takes as take (take.id)}
        <TakeCard {gen} {take} {ready} />
        {#each childGenerations(all, take.clipId) as child (child.id)}
          <GenerationView gen={child} {all} {ready} nested />
        {/each}
      {/each}
    </div>
  {/if}
</section>

<style>
  .gen {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .gen.nested {
    margin-left: 20px;
    padding-left: var(--s3);
    border-left: 1px solid var(--line);
  }
  .head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .note {
    font-weight: 500;
  }
  .takes {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
</style>
