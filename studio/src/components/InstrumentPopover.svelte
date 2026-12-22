<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { VoiceRef } from '../lib/api/voice-ref';
  import { QUESTION_PRESETS } from '../lib/flows/notes';
  import type { AskAnswer, AskRequest } from '../lib/results.svelte';
  import { prefs } from '../lib/store/prefs.svelte';
  import LanguageSelect from './LanguageSelect.svelte';
  import Modal from './Modal.svelte';
  import Popover from './Popover.svelte';
  import Slider from './Slider.svelte';
  import VoicePicker from './VoicePicker.svelte';

  /**
   * Asks an instrument's option: a language, a question (with preset chips), a voice or a length. Anchored to the
   * invoking control; a modal when there is none (palette). Dismissing resolves the request with null.
   */
  let { request }: { request: AskRequest } = $props();

  const DEFAULT_SECONDS = 8;
  const req = untrack(() => request);
  let open = $state(true);
  let language = $state(req.prefill.language ?? prefs.lastLanguage);
  let question = $state(req.prefill.question ?? '');
  let voiceRefs = $state<VoiceRef[]>([req.prefill.voice ?? { kind: 'default' }]);
  let seconds = $state<number | null>(req.prefill.seconds ?? DEFAULT_SECONDS);
  let form = $state<HTMLFormElement>();
  const anchored = !!req.anchor?.isConnected;
  const qid = `ask-q-${req.id}`;

  const ready = $derived(req.asks !== 'question' || !!question.trim());

  $effect(() => {
    if (!form) return;
    void tick().then(() => form?.querySelector<HTMLElement>('textarea, select, input, button')?.focus());
  });

  function answer(): AskAnswer {
    if (req.asks === 'language') return { language };
    if (req.asks === 'question') return { question: question.trim() };
    if (req.asks === 'voice') return { voice: voiceRefs[0] ?? { kind: 'default' } };
    return { seconds: seconds ?? DEFAULT_SECONDS };
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!ready) return;
    open = false;
    req.resolve(answer());
  }

  function cancel() {
    open = false;
    req.resolve(null);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      form?.requestSubmit();
    }
  }
</script>

{#snippet body()}
  <form class="ask stack" bind:this={form} onsubmit={submit}>
    {#if anchored}<div class="title">{req.title}</div>{/if}
    {#if req.asks === 'language'}
      <LanguageSelect bind:value={language} label="Language" showLabel />
    {:else if req.asks === 'question'}
      <div class="field">
        <label class="label" for={qid}>Question</label>
        <textarea id={qid} class="textarea" rows="3" bind:value={question} {onkeydown} placeholder="Ask about this recording"></textarea>
      </div>
      <div class="chips" role="group" aria-label="Preset questions">
        {#each QUESTION_PRESETS as q (q)}
          <button type="button" class="chip" aria-pressed={question === q} onclick={() => (question = q)}>{q}</button>
        {/each}
      </div>
    {:else if req.asks === 'voice'}
      <VoicePicker bind:refs={voiceRefs} single label="Voice" />
    {:else}
      <Slider bind:value={seconds} label="Length" min={2} max={30} step={1} defaultValue={DEFAULT_SECONDS} defaultLabel="8 s" format={(v) => `${v} s`} />
    {/if}
    <div class="row actions">
      <button type="button" class="btn sm btn-ghost" onclick={cancel}>Cancel</button>
      <button type="submit" class="btn sm" disabled={!ready}>Run</button>
    </div>
  </form>
{/snippet}

{#if anchored}
  <Popover bind:open anchor={req.anchor} width={req.asks === 'question' ? 380 : 320} label={req.title} onclose={cancel}>
    {@render body()}
  </Popover>
{:else}
  <Modal bind:open title={req.title} width={440} onclose={cancel}>
    {@render body()}
  </Modal>
{/if}

<style>
  .ask {
    gap: var(--s3);
    padding: var(--s4);
  }
  .title {
    font-weight: 500;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s1);
  }
  .chips .chip {
    text-align: left;
    white-space: normal;
    height: auto;
    min-height: 28px;
    padding-block: 4px;
  }
  .actions {
    justify-content: flex-end;
    gap: var(--s2);
  }
</style>
