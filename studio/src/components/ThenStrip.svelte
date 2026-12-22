<script lang="ts">
  import { instrument, invoke } from '../lib/instruments';
  import type { Material } from '../lib/material.svelte';
  import { thenFor, thenLabel, thenMaterial, type TextResultKind } from '../lib/then';

  /**
   * "Then…": up to 4 next steps for a result, per the Then… table; each button invokes its instrument. `kind` names
   * what text material is when it is not a note (e.g. 'continuation' for an accepted Text continuation).
   */
  let { material, resultLabel, kind }: { material: Material; resultLabel?: string; kind?: TextResultKind } = $props();

  const items = $derived(
    thenFor(material, kind)
      .map((id) => {
        const inst = instrument(id);
        const m = thenMaterial(inst.accepts, material);
        return m ? { inst, m, label: thenLabel(id, inst.label, material) } : null;
      })
      .filter((x) => x !== null)
      .slice(0, 4),
  );
</script>

{#if items.length}
  <div class="then" role="group" aria-label={resultLabel ? `Then… next steps for ${resultLabel}` : 'Then… next steps'}>
    <span class="lead" aria-hidden="true">Then…</span>
    {#each items as it (it.inst.id)}
      <button type="button" class="btn sm" onclick={(e) => invoke(it.inst.id, it.m, e.currentTarget)}>
        <span class="icon" style:color={it.inst.hue}><it.inst.icon size={16} strokeWidth={1.75} /></span>
        {it.label}
      </button>
    {/each}
  </div>
{/if}

<style>
  .then {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }
  .lead {
    font-size: var(--fs-13);
    font-weight: 500;
    color: var(--text-2);
  }
  .icon {
    display: inline-flex;
  }
</style>
