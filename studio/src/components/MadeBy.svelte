<script lang="ts">
  import { ArrowRight } from '@lucide/svelte';
  import { go } from '../app/nav';
  import { reportError } from '../lib/errors';
  import { openResult } from '../lib/instruments';
  import { chainOf, invokeRecipe, recipeFromChain, saveRecipe, stepLabel, type Chain } from '../lib/recipes';
  import { getClipMeta } from '../lib/store/clips.svelte';
  import { toast } from '../lib/toasts.svelte';
  import ClipChooser from './ClipChooser.svelte';
  import Modal from './Modal.svelte';

  /**
   * "Made by": the instrument chain that produced a clip (root → step → intermediate note or clip → … → this clip),
   * with "Run this on another clip…" (same steps and options) and "Save as recipe…" (two or more steps).
   */
  let { clipId }: { clipId: string } = $props();

  let chain = $state<Chain | null>(null);
  let choosing = $state(false);
  let saving = $state(false);
  let name = $state('');
  let runBtn = $state<HTMLButtonElement>();
  const nameId = `recipe-name-${Math.random().toString(36).slice(2, 9)}`;

  const rootId = $derived(chain?.root.kind === 'clip' ? chain.root.clipId : undefined);
  const chainLabel = $derived(chain ? chain.steps.map((s) => stepLabel(s, rootId).split(' · ')[0]).join(' → ') : '');

  $effect(() => {
    const id = clipId;
    void getClipMeta(id)?.provenance.instrument;
    let live = true;
    chainOf(id).then(
      (c) => live && (chain = c),
      () => live && (chain = null),
    );
    return () => {
      live = false;
    };
  });

  function clipName(id: string): string {
    return getClipMeta(id)?.name ?? 'Deleted clip';
  }

  function runOn(otherId: string) {
    choosing = false;
    if (!chain || !otherId) return;
    void invokeRecipe(recipeFromChain(chain, chainLabel), otherId, runBtn ?? null, { ask: false });
  }

  function startSave() {
    name = chainLabel;
    saving = true;
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    saving = false;
    try {
      const r = await saveRecipe(name, clipId);
      toast(`Saved recipe “${r.label}”`, { kind: 'ok' });
    } catch (err) {
      reportError(err);
    }
  }
</script>

<section class="panel made-by" aria-labelledby={`${nameId}-h`}>
  <h3 id={`${nameId}-h`}>Made by</h3>
  {#if chain && chain.links.length}
    <ol class="chain">
      <li>
        {#if chain.root.kind === 'clip'}
          {@const rid = chain.root.clipId}
          <button type="button" class="chip" onclick={() => go(`/clip/${rid}`)}>{clipName(rid)}</button>
        {:else}
          <span class="chip quote">“{chain.root.text.slice(0, 32)}{chain.root.text.length > 32 ? '…' : ''}”</span>
        {/if}
      </li>
      {#each chain.links as link, i (i)}
        <li><span class="arrow" aria-hidden="true"><ArrowRight size={14} strokeWidth={1.75} /></span><span class="chip step">{stepLabel(link.step, rootId)}</span></li>
        <li>
          <span class="arrow" aria-hidden="true"><ArrowRight size={14} strokeWidth={1.75} /></span>
          {#if link.output.noteId}
            {@const out = { kind: 'note' as const, clipId: link.output.clipId, noteId: link.output.noteId }}
            {@const kind = getClipMeta(out.clipId)?.notes.find((n) => n.id === out.noteId)?.kind ?? 'text'}
            <button type="button" class="chip" onclick={() => openResult(out)}>{kind} note</button>
          {:else if link.output.clipId === clipId}
            <span class="chip" aria-current="true">this clip</span>
          {:else}
            {@const cid = link.output.clipId}
            <button type="button" class="chip" onclick={() => go(`/clip/${cid}`)}>{clipName(cid)}</button>
          {/if}
        </li>
      {/each}
    </ol>
    <div class="row actions">
      {#if chain.root.kind === 'clip'}
        <button type="button" class="btn sm" bind:this={runBtn} onclick={() => (choosing = true)}>Run this on another clip…</button>
      {/if}
      <button
        type="button"
        class="btn sm"
        disabled={chain.steps.length < 2}
        title={chain.steps.length < 2 ? 'A recipe needs two or more steps' : undefined}
        onclick={startSave}>Save as recipe…</button
      >
    </div>
  {:else}
    <p class="muted small">Not made from other material by an instrument.</p>
  {/if}
</section>

<ClipChooser bind:open={choosing} title="Run this on another clip" filter={(c) => c.id !== rootId && c.id !== clipId} onpick={runOn} />

<Modal bind:open={saving} title="Save as recipe" width={420}>
  <form id={`${nameId}-form`} class="field" onsubmit={save}>
    <label class="label" for={nameId}>Recipe name</label>
    <input id={nameId} class="input" bind:value={name} maxlength="80" required />
  </form>
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (saving = false)}>Cancel</button>
    <button type="submit" class="btn" form={`${nameId}-form`}>Save</button>
  {/snippet}
</Modal>

<style>
  .made-by {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s4) var(--s5);
  }
  h3 {
    margin: 0;
    font-size: var(--fs-16);
  }
  .chain {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .chain li {
    display: inline-flex;
    align-items: center;
    gap: var(--s2);
  }
  .arrow {
    display: inline-flex;
    color: var(--text-3);
  }
  .step {
    background: var(--surface-2);
    font-weight: 500;
  }
  .quote {
    font-style: italic;
  }
  .actions {
    gap: var(--s2);
  }
</style>
