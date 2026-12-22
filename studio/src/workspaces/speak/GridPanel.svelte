<script lang="ts">
  import { X } from '@lucide/svelte';
  import Tooltip from '../../components/Tooltip.svelte';
  import { DIMENSIONS, type DimName } from '../../lib/grid';

  /** The delivery-grid panel: Dimension A (required), Dimension B (optional, not A) and Render grid. */
  let {
    grid = $bindable(),
    disabledReason,
    onrender,
    onclose,
  }: { grid: { open: boolean; a: DimName; b: DimName | null }; disabledReason: string; onrender: () => void; onclose: () => void } = $props();

  const uid = Math.random().toString(36).slice(2, 9);

  function setA(e: Event) {
    grid.a = (e.currentTarget as HTMLSelectElement).value as DimName;
    if (grid.b === grid.a) grid.b = null;
  }

  function setB(e: Event) {
    const v = (e.currentTarget as HTMLSelectElement).value;
    grid.b = v ? (v as DimName) : null;
  }
</script>

<section class="panel grid-panel enter" aria-labelledby={`gp-${uid}`}>
  <header class="row head">
    <h2 id={`gp-${uid}`} class="title">Delivery grid</h2>
    <button type="button" class="icon-btn sm" aria-label="Close the delivery grid" onclick={onclose}><X size={16} strokeWidth={1.75} /></button>
  </header>
  <div class="row body">
    <div class="field">
      <label class="label" for={`ga-${uid}`}>Dimension A</label>
      <select id={`ga-${uid}`} class="select" value={grid.a} onchange={setA}>
        {#each DIMENSIONS as d (d.name)}<option value={d.name}>{d.name}</option>{/each}
      </select>
    </div>
    <div class="field">
      <label class="label" for={`gb-${uid}`}>Dimension B (optional)</label>
      <select id={`gb-${uid}`} class="select" value={grid.b ?? ''} onchange={setB}>
        <option value="">None</option>
        {#each DIMENSIONS.filter((d) => d.name !== grid.a) as d (d.name)}<option value={d.name}>{d.name}</option>{/each}
      </select>
    </div>
    <Tooltip text={disabledReason}>
      <button type="button" class="btn render" disabled={!!disabledReason} onclick={onrender}>Render grid</button>
    </Tooltip>
  </div>
  <p class="small faint">{grid.b ? '9 cells' : '3 cells'} on one seed, so only the delivery differs.</p>
</section>

<style>
  .grid-panel {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding: var(--s3) var(--s4);
  }
  .head {
    justify-content: space-between;
  }
  .title {
    font-size: var(--fs-16);
    font-weight: 500;
    letter-spacing: 0;
  }
  .body {
    align-items: flex-end;
  }
  .field {
    flex: 1 1 140px;
  }
  .render {
    border-color: var(--text);
  }
</style>
