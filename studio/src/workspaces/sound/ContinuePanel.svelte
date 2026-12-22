<script lang="ts">
  import ClipSlot from '../../components/ClipSlot.svelte';
  import SamplingPanel from '../../components/SamplingPanel.svelte';
  import Slider from '../../components/Slider.svelte';
  import ThenStrip from '../../components/ThenStrip.svelte';
  import Tooltip from '../../components/Tooltip.svelte';
  import { server, statusLabel } from '../../lib/api/health.svelte';
  import { formatDuration } from '../../lib/clip-kinds';
  import { getClipMeta } from '../../lib/store/clips.svelte';
  import { stitchLabel } from './chain';
  import SoundCard from './SoundCard.svelte';
  import { chain, chainBusy, chainParts, chainSeconds, discard, extend, keep, reroll, setSource, stitch, type Extension } from './state.svelte';

  /** Sound → Continue: a source, its extensions (kept and pending), Extend +N s and Stitch. */
  let { ready }: { ready: boolean } = $props();

  const busy = $derived(chainBusy());
  const parts = $derived(chainParts());
  const kept = $derived(parts.length - (chain.sourceId ? 1 : 0));
  const canExtend = $derived(ready && !busy);
  const extendTip = $derived(
    server.status !== 'ready' ? statusLabel() : busy ? 'Keep, reroll or discard the pending extension first' : '',
  );
  const stitched = $derived(chain.stitchedId ? getClipMeta(chain.stitchedId) : undefined);
  /** The chain's newest kept extension (its Then… strip until a stitch exists). */
  const latest = $derived(kept ? parts[parts.length - 1] : null);

  function title(ext: Extension, i: number): string {
    const state = ext.status === 'running' ? 'rendering' : ext.status;
    return `Extension ${i + 1} · ${state}`;
  }

  function meta(ext: Extension): string {
    return `+${ext.seconds.toFixed(1)} s · seed ${ext.seed}`;
  }

  function failure(ext: Extension): string | null {
    if (ext.status === 'error') return 'This extension failed.';
    if (ext.status === 'stopped') return 'Stopped.';
    return null;
  }
</script>

<div class="cont">
  <ClipSlot clipId={chain.sourceId} label="Source" dropLabel="Continue this" onchange={(id) => setSource(id)} />
  {#if !chain.sourceId}
    <p class="hint">No source: the first extension starts from silence.</p>
  {/if}

  {#if chain.extensions.length}
    <ol class="chain" aria-label="Extensions">
      {#each chain.extensions as ext, i (ext.id)}
        <li>
          <SoundCard
            clipId={ext.clipId}
            kind="continuation"
            title={title(ext, i)}
            meta={meta(ext)}
            progress={ext.status === 'running' ? { received: ext.received, seconds: ext.seconds } : null}
            failed={failure(ext)}
            checking={ext.checking}
            pending={ext.status === 'pending'}
            compact
            bind:expanded={ext.expanded}
            then={false}
          >
            {#snippet actions()}
              {#if ext.status === 'pending'}
                <button type="button" class="btn sm" onclick={() => keep(ext)}>Keep</button>
                <button type="button" class="btn sm" disabled={!ready} onclick={() => reroll(ext)}>Reroll</button>
                <button type="button" class="btn sm" onclick={() => discard(ext)}>Discard</button>
              {:else if ext.status === 'kept'}
                <button type="button" class="btn btn-ghost sm" onclick={() => discard(ext)}>Remove</button>
              {:else if ext.status !== 'running'}
                <button type="button" class="btn btn-ghost sm" onclick={() => discard(ext)}>Dismiss</button>
              {/if}
            {/snippet}
          </SoundCard>
        </li>
      {/each}
    </ol>
  {/if}

  <SamplingPanel kind="audio" bind:variation={chain.variation} bind:sampling={chain.sampling} bind:seedMode={chain.seedMode} bind:lockedSeed={chain.lockedSeed} />
  <div class="bar">
    <div class="by">
      <Slider value={chain.seconds} label="Extend by" min={2} max={30} step={1} format={(v) => `${v} s`} onchange={(v) => (chain.seconds = v ?? 8)} />
    </div>
    <Tooltip text={extendTip}>
      <button type="button" class="btn btn-primary" disabled={!canExtend} onclick={() => void extend()}>
        Extend +{chain.seconds} s <span class="kbd">⌘↵</span>
      </button>
    </Tooltip>
    <button type="button" class="btn" disabled={parts.length < 2 || chain.stitching || busy} onclick={() => void stitch()}>
      {chain.stitching ? 'Stitching…' : stitchLabel(!!chain.sourceId, kept, chainSeconds())}
    </button>
  </div>

  {#if stitched}
    <SoundCard clipId={stitched.id} kind="stitch" title={stitched.name} meta={`Stitch · ${formatDuration(stitched.duration)}`} heardRow={false} compact />
  {:else if latest}
    <ThenStrip material={{ kind: 'clip', clipId: latest }} resultLabel={getClipMeta(latest)?.name} />
  {/if}

</div>

<style>
  .cont {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    max-width: 960px;
  }
  .hint {
    margin: calc(-1 * var(--s2)) 0 0;
  }
  .chain {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s4);
  }
  .by {
    width: 260px;
    max-width: 100%;
  }
  @media (max-width: 759px) {
    .by {
      width: 100%;
    }
    .kbd {
      display: none;
    }
  }
</style>
