<script lang="ts">
  import ThenStrip from '../../components/ThenStrip.svelte';
  import { server } from '../../lib/api/health.svelte';
  import { QUESTION_PRESETS } from '../../lib/flows/notes';
  import type { ClipMeta } from '../../lib/store/types';
  import Earlier from './Earlier.svelte';
  import RunButton from './RunButton.svelte';
  import { askInThread, isRunning, listen, sendDraft } from './state.svelte';

  /**
   * Ask: a chat thread about the clip. The first question carries the audio, follow-ups are text only. Each answer is
   * text material with its own Then… strip.
   */
  let { meta }: { meta: ClipMeta } = $props();

  const uid = Math.random().toString(36).slice(2, 9);
  const presets = QUESTION_PRESETS.slice(0, 4);
  const thread = $derived(listen.threads[meta.id]);
  const running = $derived(isRunning('ask', meta.id));
  const inThread = $derived(new Set(thread?.turns.map((t) => t.noteId) ?? []));
  const earlier = $derived(meta.notes.filter((n) => n.kind === 'answer' && !inThread.has(n.id)).sort((a, b) => b.created - a.created));

  function submit(e: SubmitEvent) {
    e.preventDefault();
    void sendDraft(meta.id);
  }
</script>

<div class="tab stack">
  <div class="presets" role="group" aria-label="Preset questions">
    {#each presets as q (q)}
      <button type="button" class="chip" disabled={running || server.status !== 'ready'} onclick={() => askInThread(meta.id, q)}>{q}</button>
    {/each}
  </div>

  {#if thread?.turns.length}
    <ol class="thread" aria-label="Questions and answers about this clip">
      {#each thread.turns as t (t.id)}
        <li class="turn enter">
          <p class="q">{t.question}</p>
          <div class="a">
            <span class="label">Answer</span>
            <div class="text" data-material="text" data-clip-id={meta.id} data-note-id={t.noteId} aria-busy={t.state === 'streaming'}>
              {t.answer || (t.state === 'streaming' ? 'Listening…' : '')}
            </div>
            {#if t.state === 'done' && t.noteId}
              <ThenStrip material={{ kind: 'text', text: t.answer, source: { clipId: meta.id, noteId: t.noteId } }} resultLabel="the answer" />
            {/if}
          </div>
        </li>
      {/each}
    </ol>
  {:else}
    <p class="empty muted">Ask anything about the recording, or pick a preset. Follow-up questions keep the thread.</p>
  {/if}

  <form class="composer" onsubmit={submit}>
    <label class="sr-only" for={`ask-${uid}`}>Question about this recording</label>
    <input
      id={`ask-${uid}`}
      class="input grow"
      placeholder={thread?.turns.length ? 'Ask a follow-up about this recording' : 'Ask about this recording'}
      maxlength="2000"
      bind:value={listen.drafts[meta.id]}
    />
    {#if thread?.turns.length}
      <button type="button" class="btn btn-ghost" disabled={running} onclick={() => delete listen.threads[meta.id]}>Start over</button>
    {/if}
    <RunButton label="Ask" busyLabel="Answering…" busy={running} primary onclick={() => void sendDraft(meta.id)} />
  </form>

  <Earlier clipId={meta.id} notes={earlier} />
</div>

<style>
  .presets {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .presets .chip {
    height: auto;
    min-height: 28px;
    padding-block: 4px;
    text-align: left;
  }
  .thread {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s5);
  }
  .turn {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
  }
  .q {
    align-self: flex-end;
    max-width: 80%;
    margin: 0;
    padding: var(--s2) var(--s4);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-lg);
    background: var(--surface);
    overflow-wrap: anywhere;
  }
  .a {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .text {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    line-height: 1.6;
    user-select: text;
  }
  .composer {
    display: flex;
    align-items: center;
    gap: var(--s2);
    flex-wrap: wrap;
    margin-top: var(--s2);
  }
  .composer .input {
    min-width: 200px;
  }
  .empty {
    margin: var(--s2) 0;
  }
</style>
