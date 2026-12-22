<script lang="ts">
  import { onDestroy } from 'svelte';
  import { Check, MessagesSquare, Mic, PenLine, Square, Undo2 } from '@lucide/svelte';
  import { PRIMARY_EVENT } from '../app/keys';
  import ClipCard from '../components/ClipCard.svelte';
  import Segmented from '../components/Segmented.svelte';
  import ThenStrip from '../components/ThenStrip.svelte';
  import Tooltip from '../components/Tooltip.svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import { server, statusLabel } from '../lib/api/health.svelte';
  import { complete } from '../lib/api/text';
  import { streamStart } from '../lib/audio/transport.svelte';
  import { dropToTextEditor } from '../lib/drops';
  import { reportError } from '../lib/errors';
  import { toDialogue } from '../lib/flows/open';
  import { speakText } from '../lib/flows/speak';
  import { handoff, openSpeak } from '../lib/handoff.svelte';
  import { runJob } from '../lib/jobs.svelte';
  import type { Material } from '../lib/material.svelte';
  import { getClipMeta } from '../lib/store/clips.svelte';
  import { useDoc } from '../lib/store/docs.svelte';
  import { prefs } from '../lib/store/prefs.svelte';
  import ContinuationEditor from './text/ContinuationEditor.svelte';
  import Dial from './text/Dial.svelte';
  import ReadAloud from './text/ReadAloud.svelte';
  import {
    acceptPending,
    applyPreset,
    MAX_TOKENS,
    newTextDoc,
    pendingText,
    readText,
    setDial,
    undoPending,
    type DialKey,
    type Range,
    type ReadScope,
    type TextDoc,
    type TextPreset,
  } from './text/doc';

  const handle = useDoc<TextDoc>('text', null, () => ({ title: 'Untitled', data: newTextDoc() }));
  onDestroy(() => void handle.destroy());

  const d = $derived(handle.doc?.data ?? null);
  const docId = $derived(handle.doc?.id);

  let editor = $state<ContinuationEditor>();
  let selection = $state<Range>({ start: 0, end: 0 });
  /** The running Continue request (Stop aborts it). */
  let streamCtl = $state<AbortController | null>(null);
  let reading = $state(false);
  let lastReadId = $state<string | null>(null);
  let dropping = $state(false);

  const ready = $derived(server.status === 'ready');
  const notReady = $derived(ready ? null : statusLabel());
  const hasText = $derived(!!d?.text.trim());
  const hasSelection = $derived(!!d && selection.end > selection.start && !!d.text.slice(selection.start, selection.end).trim());
  const lastRead = $derived(lastReadId ? getClipMeta(lastReadId) : undefined);
  const acceptedMaterial = $derived<Extract<Material, { kind: 'text' }> | null>(d?.accepted && !d.pending ? { kind: 'text', text: d.accepted, source: { docId } } : null);

  const PRESETS: { value: TextPreset; label: string; title: string }[] = [
    { value: 'creative', label: 'Creative', title: 'T 0.8 · p 0.95 · rep 1.3' },
    { value: 'precise', label: 'Precise', title: 'Greedy: temperature 0' },
    { value: 'custom', label: 'Custom', title: 'Your own dial values' },
  ];
  const fmt2 = (v: number) => String(Math.round(v * 100) / 100);

  // Keep the doc's title in step with its first words (for export and the docs store).
  $effect(() => {
    const doc = handle.doc;
    if (!doc) return;
    const t = doc.data.text.replace(/\s+/g, ' ').trim();
    const title = t ? (t.length > 40 ? `${t.slice(0, 40).trimEnd()}…` : t) : 'Untitled';
    if (doc.title !== title) doc.title = title;
  });

  // Cross-workspace prefill: Write on / Open in Text.
  $effect(() => {
    const intent = handoff.text;
    if (!intent || !handle.loaded || !d) return;
    handoff.text = null;
    streamCtl?.abort();
    d.text = intent.text;
    d.pending = null;
    d.accepted = null;
    selection = { start: intent.text.length, end: intent.text.length };
    if (intent.continue) queueMicrotask(() => void continueText());
  });

  $effect(() => {
    const f = () => void continueText();
    window.addEventListener(PRIMARY_EVENT, f);
    return () => window.removeEventListener(PRIMARY_EVENT, f);
  });

  onDestroy(() => streamCtl?.abort());

  function choosePreset(p: TextPreset) {
    if (d) applyPreset(d, p);
  }

  function dial(key: DialKey, v: number) {
    if (d) setDial(d, key, v);
  }

  async function continueText() {
    const doc = d;
    if (!doc || streamCtl || !ready || !doc.text.trim()) return;
    acceptPending(doc);
    doc.accepted = null;
    const prompt = doc.text;
    const start = prompt.length;
    const range = { start, end: start };
    doc.pending = range;
    const ctl = new AbortController();
    streamCtl = ctl;
    const sampling = $state.snapshot(doc.sampling);
    try {
      await runJob('complete', 'Continue text', (signal) => {
        signal.addEventListener('abort', () => ctl.abort());
        return complete(
          prompt,
          { maxTokens: doc.maxTokens, sampling },
          (_delta, soFar) => {
            if (ctl.signal.aborted || !doc.pending) return;
            doc.text = prompt + soFar;
            doc.pending = { start, end: doc.text.length };
          },
          ctl.signal,
        );
      });
    } catch (err) {
      reportError(err, () => void continueText());
    } finally {
      if (streamCtl === ctl) streamCtl = null;
      if (doc.pending && !pendingText(doc)) doc.pending = null;
    }
  }

  function stopContinue() {
    streamCtl?.abort();
  }

  function accept() {
    if (d) acceptPending(d);
    editor?.focus();
  }

  function undo() {
    if (!d) return;
    undoPending(d);
    selection = { start: d.text.length, end: d.text.length };
    editor?.focus();
  }

  async function onDrop(m: Material) {
    if (!d) return;
    dropping = true;
    try {
      const text = await dropToTextEditor(m);
      if (!text.trim()) return;
      acceptPending(d);
      editor?.insertAtCaret(text.trim());
    } catch (err) {
      reportError(err);
    } finally {
      dropping = false;
    }
  }

  async function read(scope: ReadScope) {
    const doc = d;
    if (!doc || reading) return;
    const text = readText(doc.text, scope, selection);
    if (!text) return;
    const voiceRefs = $state.snapshot(doc.voiceRefs);
    const live = prefs.autoplay ? streamStart('Read aloud') : null;
    reading = true;
    try {
      const clip = await runJob('speech', 'Read aloud', (signal) =>
        speakText(text, { voiceRefs, variation: 'balanced' }, live ? (pcm) => live.push(pcm) : undefined, signal),
      );
      live?.setClipId(clip.id);
      live?.end();
      lastReadId = clip.id;
    } catch (err) {
      live?.stop();
      reportError(err, () => void read(scope));
    } finally {
      reading = false;
    }
  }

  function openInSpeak() {
    if (d && hasText) openSpeak({ script: d.text.trim() });
  }

  async function sendToDialogue() {
    if (!d || !hasText) return;
    try {
      await toDialogue(d.text.trim());
    } catch (err) {
      reportError(err);
    }
  }
</script>

<WorkspaceHeader title="Text" description="Write on from a passage, then hear it read aloud." />

{#if d}
  <div class="text-ws stack">
    <div class="controls">
      <Segmented options={PRESETS} value={d.preset} label="Sampling preset" onchange={choosePreset} />
      <div class="dials" role="group" aria-label="Sampling dials">
        <Dial label="Temperature" value={d.sampling.temperature ?? null} min={0} max={2} step={0.05} rest={1} format={fmt2} onchange={(v) => dial('temperature', v)} />
        <Dial label="Top-p" value={d.sampling.top_p ?? null} min={0.05} max={1} step={0.01} rest={1} format={fmt2} onchange={(v) => dial('top_p', v)} />
        <Dial
          label="Repetition"
          value={d.sampling.repetition_penalty ?? null}
          min={1}
          max={2}
          step={0.05}
          rest={1}
          format={fmt2}
          onchange={(v) => dial('repetition_penalty', v)}
        />
        <Dial label="Max tokens" value={d.maxTokens} min={MAX_TOKENS.min} max={MAX_TOKENS.max} step={10} onchange={(v) => (d.maxTokens = v)} />
      </div>
    </div>

    <div class="actions row">
      {#if streamCtl}
        <button type="button" class="btn btn-primary" onclick={stopContinue}><Square size={16} strokeWidth={1.75} />Stop</button>
      {:else if notReady}
        <Tooltip text={notReady}>
          <button type="button" class="btn btn-primary" disabled><PenLine size={18} strokeWidth={1.75} />Continue <span class="kbd-hint">⌘↵</span></button>
        </Tooltip>
      {:else}
        <button type="button" class="btn btn-primary" disabled={!hasText} onclick={() => void continueText()} aria-keyshortcuts="Control+Enter Meta+Enter">
          <PenLine size={18} strokeWidth={1.75} />Continue <span class="kbd-hint">⌘↵</span>
        </button>
      {/if}
      <button type="button" class="btn" disabled={!hasText || !!streamCtl} onclick={openInSpeak}><Mic size={18} strokeWidth={1.75} />Open in Speak</button>
      <button type="button" class="btn" disabled={!hasText || !!streamCtl} onclick={() => void sendToDialogue()}>
        <MessagesSquare size={18} strokeWidth={1.75} />Send to Dialogue
      </button>
      <span class="grow"></span>
      <ReadAloud bind:refs={d.voiceRefs} bind:scope={d.readScope} {hasSelection} {hasText} disabledReason={notReady} busy={reading} onread={(s) => void read(s)} />
    </div>

    <ContinuationEditor
      bind:this={editor}
      bind:value={d.text}
      bind:selection
      pending={d.pending}
      streaming={!!streamCtl}
      {docId}
      label="Document"
      placeholder="Write the start of a story, a letter, a script… then Continue."
      describedby={d.pending ? 'text-cont-hint' : undefined}
      onbeforetype={() => d && acceptPending(d)}
      ondropmaterial={(m) => void onDrop(m)}
    />

    <div class="under" aria-live="polite">
      {#if dropping}
        <span class="muted small">Transcribing into the document…</span>
      {/if}
      {#if d.pending}
        <div class="row">
          <button type="button" class="btn sm" disabled={!!streamCtl} onclick={accept}><Check size={16} strokeWidth={1.75} />Accept</button>
          <button type="button" class="btn sm" disabled={!!streamCtl} onclick={undo}><Undo2 size={16} strokeWidth={1.75} />Undo continuation</button>
          <span id="text-cont-hint" class="muted small">
            {streamCtl ? 'Writing on… the new text is highlighted.' : 'New text is highlighted. Typing or clicking Accept keeps the continuation.'}
          </span>
        </div>
      {:else if acceptedMaterial}
        <div class="accepted stack" data-material="text" data-doc-id={docId}>
          <span class="small muted">Accepted continuation: “{acceptedMaterial.text.length > 80 ? `${acceptedMaterial.text.slice(0, 80)}…` : acceptedMaterial.text}”</span>
          <ThenStrip material={acceptedMaterial} kind="continuation" resultLabel="the accepted continuation" />
        </div>
      {/if}
    </div>

    {#if lastRead}
      <section class="read-result enter stack" aria-label="Read aloud result">
        <h2 class="small muted">Read aloud</h2>
        <ClipCard clip={lastRead} />
      </section>
    {/if}
  </div>
{:else}
  <p class="muted" aria-live="polite">Opening…</p>
{/if}

<style>
  .text-ws {
    gap: var(--s4);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--s4) var(--s6);
  }
  .dials {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s3) var(--s5);
    flex: 1;
    min-width: 0;
  }
  .kbd-hint {
    font-family: var(--mono);
    font-size: var(--fs-12);
    opacity: 0.75;
  }
  .under {
    min-height: 32px;
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .accepted {
    gap: var(--s2);
  }
  .read-result {
    max-width: 420px;
    gap: var(--s2);
  }
  .read-result h2 {
    margin: 0;
    font-weight: 500;
    letter-spacing: 0;
  }
  @media (max-width: 759px) {
    .controls {
      flex-direction: column;
      align-items: stretch;
      gap: var(--s3);
    }
    .dials {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--s3) var(--s4);
    }
    .kbd-hint {
      display: none;
    }
    .actions .grow {
      display: none;
    }
    .read-result {
      max-width: none;
    }
  }
</style>
