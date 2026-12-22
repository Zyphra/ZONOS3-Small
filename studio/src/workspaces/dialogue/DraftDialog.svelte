<script lang="ts" module>
  /** The completion prompt for a drafted dialogue (Product design → Dialogue → Draft with the model). */
  export function draftPrompt(speakers: string[], topic: string): string {
    const [a, b, ...rest] = speakers;
    const about = topic.trim().replace(/[.!?。]+$/, '');
    return `Transcript of a conversation between ${a} and ${b}${rest.map((n) => `, ${n}`).join('')} about ${about}.\n\n${a}:`;
  }
</script>

<script lang="ts">
  import { Plus, X } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import { isAbort } from '../../lib/api/client';
  import { server, statusLabel } from '../../lib/api/health.svelte';
  import { complete } from '../../lib/api/text';
  import { castMember, newLine, type DialogueDoc } from '../../lib/dialogue';
  import { reportError } from '../../lib/errors';
  import { runJob } from '../../lib/jobs.svelte';
  import { draftLines, type DraftLine } from '../../lib/text/script';
  import { toast } from '../../lib/toasts.svelte';
  import Modal from '../../components/Modal.svelte';
  import Tooltip from '../../components/Tooltip.svelte';

  /**
   * Draft with the model: a streamed `/v1/completions` transcript between the speakers, parsed into `Name: line` rows
   * and stopped once the line count is reached. The lines join the dialogue with the "Draft" badge.
   */
  let { open = $bindable(false), doc }: { open?: boolean; doc: DialogueDoc } = $props();

  let topic = $state('');
  let speakers = $state<string[]>([]);
  let count = $state(8);
  let adding = $state('');
  let rows = $state<DraftLine[]>([]);
  let running = $state(false);
  let ctl: AbortController | null = null;
  let stopped = false;

  $effect(() => {
    if (!open) return;
    untrack(() => {
      speakers = doc.cast.map((c) => c.name.trim()).filter(Boolean).slice(0, 6);
      rows = [];
    });
  });

  const ready = $derived(server.status === 'ready');
  const doneRows = $derived(rows.filter((r) => r.done));
  const valid = $derived(!!topic.trim() && speakers.length >= 2 && count >= 1);

  function addSpeaker(e: SubmitEvent) {
    e.preventDefault();
    const n = adding.trim().replace(/:/g, '');
    if (n && !speakers.some((s) => s.toLowerCase() === n.toLowerCase())) speakers.push(n);
    adding = '';
  }

  async function draft() {
    if (!valid || running) return;
    const names = [...speakers];
    const want = count;
    const prompt = draftPrompt(names, topic);
    const lead = `${names[0]}:`;
    ctl = new AbortController();
    stopped = false;
    running = true;
    rows = [];
    const local = ctl;
    let text = lead;
    try {
      await runJob('complete', 'Draft dialogue', async (signal) => {
        const sig = AbortSignal.any([signal, local.signal]);
        const res = await complete(
          prompt,
          { maxTokens: 400, sampling: { temperature: 0.8, top_p: 0.95, repetition_penalty: 1.3 } },
          (_d, soFar) => {
            text = lead + soFar;
            rows = draftLines(text, names);
            if (rows.filter((r) => r.done).length >= want) local.abort();
          },
          sig,
        );
        text = lead + res.text;
      });
    } catch (e) {
      if (!isAbort(e) && !local.signal.aborted) {
        running = false;
        reportError(e, draft);
        return;
      }
    }
    running = false;
    if (stopped && !open) return;
    // Lines still streaming when the count was reached or Stop was pressed are left out.
    const all = draftLines(text, names);
    const finished = local.signal.aborted ? all.filter((r) => r.done) : all;
    add(finished.slice(0, want), names);
  }

  function add(lines: DraftLine[], names: string[]) {
    for (const n of names) {
      if (!doc.cast.some((c) => c.name.trim().toLowerCase() === n.toLowerCase())) doc.cast.push(castMember(n, { kind: 'default' }, doc.cast.length));
    }
    const byName = new Map(doc.cast.map((c) => [c.name.trim().toLowerCase(), c.id]));
    for (const l of lines) {
      const id = byName.get(l.name.toLowerCase());
      if (id) doc.lines.push(newLine(id, l.text, { draft: true }));
    }
    toast(lines.length ? `Added ${lines.length} drafted line${lines.length === 1 ? '' : 's'}` : 'The model wrote no lines for this cast', { kind: lines.length ? 'ok' : 'info' });
    open = false;
  }

  function stop() {
    ctl?.abort();
  }

  function cancel() {
    stopped = true;
    ctl?.abort();
    open = false;
  }
</script>

<Modal bind:open title="Draft with the model" width={600} onclose={() => running && cancel()}>
  <div class="draft">
    <label class="field">
      <span class="label">Topic</span>
      <input class="input" bind:value={topic} placeholder="e.g. leaving at seven for a Saturday road trip" disabled={running} />
    </label>
    <div class="field">
      <span class="label" id="draft-speakers">Speakers (the cast; at least 2)</span>
      <div class="chips" role="group" aria-labelledby="draft-speakers">
        {#each speakers as s, i (s)}
          <span class="chip">
            {s}
            <button type="button" class="x" aria-label={`Remove ${s}`} disabled={running} onclick={() => speakers.splice(i, 1)}><X size={12} strokeWidth={2} /></button>
          </span>
        {/each}
        <form class="add" onsubmit={addSpeaker}>
          <input class="input sm" aria-label="Add a speaker" placeholder="Name" maxlength="40" bind:value={adding} disabled={running} />
          <button type="submit" class="btn sm" disabled={!adding.trim() || running}><Plus size={14} strokeWidth={1.75} /> Add</button>
        </form>
      </div>
      {#if speakers.length < 2}<span class="hint warn">Add at least two speakers.</span>{/if}
    </div>
    <label class="field lines">
      <span class="label">Lines</span>
      <input class="input" type="number" min="1" max="40" bind:value={count} disabled={running} />
    </label>
    {#if running || rows.length}
      <div class="status" aria-live="polite">
        <strong>{running ? `Drafting… ${doneRows.length} of ${count} lines` : `${doneRows.length} lines`}</strong>
        {#if running}<button type="button" class="btn sm" onclick={stop}>Stop</button>{/if}
      </div>
      <ol class="preview" data-material="text">
        {#each rows as r, i (i)}
          <li class:faint={!r.done}>
            <strong>{r.name}:</strong>
            {r.text}
            {#if r.done}<span class="badge plain">Draft</span>{/if}
          </li>
        {/each}
      </ol>
    {/if}
    <p class="small muted">Drafted by the model: read before you render. Lines are added with a Draft badge.</p>
  </div>
  {#snippet footer()}
    <button type="button" class="btn" onclick={cancel}>Cancel</button>
    <Tooltip text={ready ? '' : statusLabel()}>
      <button type="button" class="btn btn-primary" disabled={!valid || running || !ready} onclick={draft}>Draft</button>
    </Tooltip>
  {/snippet}
</Modal>

<style>
  .draft {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }
  .chip .x {
    display: inline-flex;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    cursor: pointer;
  }
  .add {
    display: flex;
    gap: var(--s1);
  }
  .add .input {
    width: 120px;
  }
  .lines .input {
    width: 120px;
  }
  .status {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .preview {
    margin: 0;
    padding: var(--s3) var(--s4);
    list-style: none;
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: var(--surface-2);
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    max-height: 240px;
    overflow: auto;
  }
  .preview li {
    display: flex;
    gap: var(--s2);
    align-items: baseline;
  }
  .preview .badge {
    margin-left: auto;
  }
</style>
