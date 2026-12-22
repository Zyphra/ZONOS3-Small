<script lang="ts">
  import SamplingPanel from '../../components/SamplingPanel.svelte';
  import Segmented from '../../components/Segmented.svelte';
  import Slider from '../../components/Slider.svelte';
  import Tooltip from '../../components/Tooltip.svelte';
  import { server, statusLabel } from '../../lib/api/health.svelte';
  import { formatDuration } from '../../lib/clip-kinds';
  import { dropToSoundPrompt } from '../../lib/drops';
  import { reportError } from '../../lib/errors';
  import { droptarget, type Material } from '../../lib/material.svelte';
  import { MAX_STATED_SECONDS } from '../../lib/sound-prompt';
  import { getClipMeta } from '../../lib/store/clips.svelte';
  import SoundCard from './SoundCard.svelte';
  import { checkTake, EXAMPLES, gen, generate, type Generation, type Take } from './state.svelte';

  /** Sound → Generate: prompt, examples, length, variations and sampling on the left; the results on the right. */
  let { ready }: { ready: boolean } = $props();

  let promptEl = $state<HTMLTextAreaElement>();
  let describing = $state(false);
  const canGenerate = $derived(ready && gen.prompt.trim().length > 0);
  const tip = $derived(server.status === 'ready' ? (gen.prompt.trim() ? '' : 'Write a prompt first') : statusLabel());

  /** Drop: a clip is described into the prompt, text is inserted at the caret. */
  async function onDrop(m: Material) {
    if (m.kind === 'text') {
      insert(m.text);
      return;
    }
    describing = true;
    try {
      gen.prompt = await dropToSoundPrompt(m);
    } catch (err) {
      reportError(err, () => void onDrop(m));
    } finally {
      describing = false;
    }
  }

  function insert(text: string) {
    const el = promptEl;
    const focused = !!el && document.activeElement === el;
    const at = focused ? el.selectionStart : gen.prompt.length;
    const end = focused ? el.selectionEnd : gen.prompt.length;
    gen.prompt = gen.prompt.slice(0, at) + text + gen.prompt.slice(end);
  }

  const LETTERS = 'ABCD';

  function takeTitle(g: Generation, i: number): string {
    return g.takes.length > 1 ? `${LETTERS[i]} · ${g.prompt}` : g.prompt;
  }

  function takeMeta(t: Take): string {
    const c = t.clipId ? getClipMeta(t.clipId) : undefined;
    return `Sound · ${c ? formatDuration(c.duration) : '…'} · seed ${t.seed}`;
  }

  function failure(t: Take): string | null {
    if (t.status === 'error') return 'This take failed.';
    if (t.status === 'stopped') return 'Stopped.';
    return null;
  }
</script>

<div class="gen">
  <section class="controls" aria-label="Generate settings">
    <div class="field prompt" use:droptarget={{ label: 'Describe into the prompt', accepts: ['clip', 'text'], onDrop }}>
      <label class="label" for="sound-prompt">Prompt</label>
      <textarea
        id="sound-prompt"
        class="textarea"
        rows="4"
        bind:this={promptEl}
        bind:value={gen.prompt}
        placeholder="Describe a sound, e.g. waves on a pebble beach at dusk"
        aria-busy={describing}
      ></textarea>
      {#if describing}<p class="hint" role="status">Describing the clip into the prompt…</p>{/if}
    </div>

    <div class="examples" role="group" aria-label="Example prompts">
      {#each EXAMPLES as ex (ex)}
        <button type="button" class="chip" aria-pressed={gen.prompt === ex} onclick={() => (gen.prompt = ex)}>{ex}</button>
      {/each}
    </div>

    <div>
      <Slider value={gen.seconds} label="Length" min={1} max={60} step={1} format={(v) => `${v} s`} onchange={(v) => (gen.seconds = v ?? 8)} />
      <p class="hint">
        {gen.seconds <= MAX_STATED_SECONDS
          ? 'The prompt asks for this length, as in training.'
          : `Over ${MAX_STATED_SECONDS} s the model can't be asked for a length: it runs until this limit.`}
      </p>
    </div>

    <div class="inline">
      <span class="label" id="sound-variations">Variations</span>
      <Segmented
        options={[1, 2, 3, 4].map((n) => ({ value: n, label: String(n) }))}
        value={gen.variations}
        label="Variations"
        onchange={(n) => (gen.variations = n)}
      />
    </div>

    <SamplingPanel kind="audio" bind:variation={gen.variation} bind:sampling={gen.sampling} bind:seedMode={gen.seedMode} bind:lockedSeed={gen.lockedSeed} />

    <div>
      <Tooltip text={tip}>
        <button type="button" class="btn btn-primary" disabled={!canGenerate} onclick={() => void generate()}>
          Generate <span class="kbd">⌘↵</span>
        </button>
      </Tooltip>
    </div>
  </section>

  <section class="results" aria-labelledby="sound-results">
    <h2 id="sound-results">Results</h2>
    {#each gen.results as g (g.id)}
      {#each g.takes as t, i (t.id)}
        <SoundCard
          clipId={t.clipId}
          kind="sound"
          title={takeTitle(g, i)}
          meta={takeMeta(t)}
          progress={t.status === 'running' ? { received: t.received, seconds: g.seconds } : null}
          failed={failure(t)}
          checking={t.checking}
          oncheck={() => checkTake(t)}
          compact
        />
      {/each}
    {:else}
      <div class="empty">
        <p class="headline">No sounds yet</p>
        <p class="muted">Describe a sound, or pick an example, then Generate. Results land on the shelf too.</p>
      </div>
    {/each}
  </section>
</div>

<style>
  .gen {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--s6);
    align-items: start;
  }
  .controls,
  .results {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    min-width: 0;
  }
  .prompt {
    position: relative;
  }
  .prompt textarea {
    resize: vertical;
  }
  .examples {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--s2);
  }
  .examples .chip {
    max-width: 100%;
    height: auto;
    min-height: 28px;
    padding-block: var(--s1);
    white-space: normal;
    text-align: left;
  }
  .inline {
    display: flex;
    align-items: center;
    gap: var(--s3);
  }
  h2 {
    margin: 0;
    font-size: var(--fs-20);
    font-weight: 300;
  }
  .empty {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding: var(--s6) var(--s5);
    border: 1px dashed var(--line);
    border-radius: var(--r-md);
  }
  .empty p {
    margin: 0;
  }
  .headline {
    font-size: var(--fs-20);
    font-weight: 300;
    letter-spacing: -0.02em;
  }
  @media (max-width: 1099px) {
    .gen {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  @media (max-width: 759px) {
    .kbd {
      display: none;
    }
    .examples .chip {
      min-height: 44px;
    }
  }
</style>
