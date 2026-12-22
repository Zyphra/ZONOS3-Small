<script lang="ts">
  import { Copy } from '@lucide/svelte';
  import { reportError } from '../../lib/errors';
  import { instrument, type InstrumentId } from '../../lib/instruments';
  import { getClipMeta } from '../../lib/store/clips.svelte';
  import type { ClipMeta } from '../../lib/store/types';
  import { toast } from '../../lib/toasts.svelte';

  /** How a clip was made: route, seed, voice, TTFA, finish reason, source clips, and the request params as JSON. */
  let { clip }: { clip: ClipMeta } = $props();

  const p = $derived(clip.provenance);
  const json = $derived(JSON.stringify(p.instrument ? { ...p.params, instrument: p.instrument.instrument } : p.params, null, 2));
  const instLabel = $derived.by(() => {
    const id = p.instrument?.instrument;
    if (!id) return null;
    try {
      return instrument(id as InstrumentId).label.replace(/…$/, '');
    } catch {
      return id;
    }
  });
  const usage = $derived(
    p.usage
      ? Object.entries(p.usage)
          .map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`)
          .join(' · ')
      : '',
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(json);
      toast('Copied params', { kind: 'ok' });
    } catch (err) {
      reportError(err);
    }
  }
</script>

<section class="panel prov" aria-labelledby={`prov-${clip.id}`}>
  <h2 id={`prov-${clip.id}`}>Provenance</h2>
  <dl>
    <dt>Route</dt>
    <dd class="mono">{p.route}</dd>
    {#if instLabel}
      <dt>Instrument</dt>
      <dd>{instLabel}</dd>
    {/if}
    {#if p.recipe}
      <dt>Recipe</dt>
      <dd>{p.recipe.id}</dd>
    {/if}
    {#if p.role}
      <dt>Role</dt>
      <dd>{p.role === 'user' ? 'You' : 'Assistant'}</dd>
    {/if}
    {#if p.seed != null}
      <dt>Seed</dt>
      <dd class="mono">{p.seed}</dd>
    {/if}
    {#if p.voice}
      <dt>Voice</dt>
      <dd>{p.voice}</dd>
    {/if}
    {#if p.ttfaMs != null}
      <dt>TTFA</dt>
      <dd class="mono">{(p.ttfaMs / 1000).toFixed(2)} s</dd>
    {/if}
    {#if p.finishReason}
      <dt>Finish</dt>
      <dd class="mono">{p.finishReason}{p.finishReason === 'length' ? ' · cut at the length limit' : ''}</dd>
    {/if}
    {#if usage}
      <dt>Usage</dt>
      <dd class="mono">{usage}</dd>
    {/if}
    {#if clip.sources.length}
      <dt>{clip.sources.length > 1 ? 'Sources' : 'Source'}</dt>
      <dd class="sources">
        {#each clip.sources as id (id)}
          {@const src = getClipMeta(id)}
          {#if src}
            <a href={`#/clip/${id}`}>{src.name}</a>
          {:else}
            <span class="faint">Deleted clip</span>
          {/if}
        {/each}
      </dd>
    {/if}
  </dl>
  <pre class="params mono" aria-label="Request params">{json}</pre>
  <div class="row end">
    <button type="button" class="btn sm" onclick={copy}><Copy size={16} strokeWidth={1.75} />Copy params</button>
  </div>
</section>

<style>
  .prov {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s4) var(--s5);
  }
  h2 {
    font-size: var(--fs-16);
    font-weight: 500;
    letter-spacing: 0;
  }
  dl {
    display: grid;
    grid-template-columns: 88px minmax(0, 1fr);
    gap: var(--s2) var(--s3);
    margin: 0;
  }
  dt {
    font-size: var(--fs-12);
    color: var(--text-3);
    padding-top: 2px;
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .sources {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
  }
  .sources a {
    color: var(--text);
  }
  .params {
    margin: 0;
    max-height: 280px;
    overflow: auto;
    padding: var(--s3);
    border: 1px solid var(--line);
    border-radius: var(--r-sm);
    background: var(--surface-2);
    font-size: var(--fs-12);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .end {
    justify-content: flex-end;
  }
</style>
