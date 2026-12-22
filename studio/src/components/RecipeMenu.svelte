<script lang="ts">
  import { ChevronRight } from '@lucide/svelte';
  import { clipRecipes, invokeRecipe, type Recipe } from '../lib/recipes';
  import Popover from './Popover.svelte';

  /**
   * "Recipes ▸" inside a clip menu: a menuitem opening a flyout of the built-in and saved recipes whose first step
   * takes a clip. Picking one asks its options (prefilled) and runs it on the clip, its result anchored at `anchor`.
   */
  let { clipId, anchor, onpick }: { clipId: string; anchor: HTMLElement | null | undefined; onpick?: () => void } = $props();

  let open = $state(false);
  let item = $state<HTMLButtonElement>();
  let recipes = $state<Recipe[]>([]);

  $effect(() => {
    if (!open) return;
    void clipRecipes().then((r) => (recipes = r));
  });

  function pick(r: Recipe) {
    open = false;
    onpick?.();
    void invokeRecipe(r, clipId, anchor ?? null);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      open = true;
    }
  }
</script>

<button type="button" role="menuitem" class="item" aria-haspopup="menu" aria-expanded={open} bind:this={item} onclick={() => (open = !open)} {onkeydown}>
  <span class="grow">Recipes</span>
  <ChevronRight size={16} strokeWidth={1.75} />
</button>
<Popover bind:open anchor={item} placement="left-start" role="menu" label="Recipes" width={260}>
  <div class="menu">
    <div class="head">Recipes</div>
    {#each recipes as r (r.id)}
      <button type="button" role="menuitem" class="item" onclick={() => pick(r)}>{r.label}</button>
    {:else}
      <div class="head">Loading…</div>
    {/each}
  </div>
</Popover>
