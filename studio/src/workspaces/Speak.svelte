<script lang="ts">
  import { untrack } from 'svelte';
  import { Grid3x3, Rows3, Sparkles, X } from '@lucide/svelte';
  import { go } from '../app/nav';
  import { isTextField, PRIMARY_EVENT } from '../app/keys';
  import ClipChooser from '../components/ClipChooser.svelte';
  import SamplingPanel from '../components/SamplingPanel.svelte';
  import Segmented from '../components/Segmented.svelte';
  import Switch from '../components/Switch.svelte';
  import TagEditor from '../components/TagEditor.svelte';
  import Tooltip from '../components/Tooltip.svelte';
  import VoicePicker from '../components/VoicePicker.svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import { server, statusLabel } from '../lib/api/health.svelte';
  import { voiceLabel, type VoiceRef } from '../lib/api/voice-ref';
  import { castMember, createDialogue, newLine } from '../lib/dialogue';
  import { dropToInstructions, dropToScript } from '../lib/drops';
  import { reportError } from '../lib/errors';
  import { matchDelivery } from '../lib/flows/notes';
  import { handoff, type SpeakIntent } from '../lib/handoff.svelte';
  import { runJob } from '../lib/jobs.svelte';
  import { droptarget, type Material } from '../lib/material.svelte';
  import { splitSentences } from '../lib/sentences';
  import { MAX_SCRIPT, rootGenerations, sentencePlan, type SpeakDoc } from '../lib/speak';
  import { getClipMeta } from '../lib/store/clips.svelte';
  import type { DocHandle } from '../lib/store/docs.svelte';
  import { toast } from '../lib/toasts.svelte';
  import { findVoice, voices } from '../lib/voices.svelte';
  import GenerationView from './speak/GenerationView.svelte';
  import GridPanel from './speak/GridPanel.svelte';
  import { audition, generate, handleCreated, live, pruneOnce, renderGrid, speakHandle, starAuditioned } from './speak/session.svelte';

  const PAUSE_TOAST = 'Pause marks on: the model reads [pause] tags as timed gaps';
  /** How long to wait for the voice list before creating a first doc without Harper. */
  const VOICES_WAIT_MS = 2500;

  let handle = $state<DocHandle<SpeakDoc> | null>(handleCreated() ? speakHandle() : null);
  let editor = $state<TagEditor>();
  let instructionsInput = $state<HTMLInputElement>();
  let chooserOpen = $state(false);
  let matching = $state(false);
  let splitting = $state(false);

  // The first doc defaults to Harper: create it once the voice list is in (or after a short wait).
  $effect(() => {
    if (handle) return;
    if (voices.loaded) {
      handle = speakHandle();
      return;
    }
    const t = setTimeout(() => (handle = speakHandle()), VOICES_WAIT_MS);
    return () => clearTimeout(t);
  });

  $effect(() => {
    if (handle?.loaded) pruneOnce();
  });

  const d = $derived(handle?.doc?.data ?? null);
  const ready = $derived(server.status === 'ready');
  const firstRef = $derived<VoiceRef>(d?.voiceRefs.find((r) => r.kind !== 'default') ?? { kind: 'default' });
  const voiceCount = $derived(d ? Math.max(1, d.voiceRefs.filter((r) => r.kind !== 'default').length) : 1);
  const lang = $derived(firstRef.kind === 'registered' ? findVoice(firstRef.name)?.lang : undefined);
  const scriptOk = $derived(!!d && !!d.script.trim() && d.script.length <= MAX_SCRIPT);
  const generateBlock = $derived(!ready ? statusLabel() : !d?.script.trim() ? 'Write a script first' : !scriptOk ? 'The script is over 4096 characters' : '');
  const sentences = $derived(d ? splitSentences(d.script, lang).length : 0);
  const roots = $derived(d ? rootGenerations(d.generations) : []);

  // Cross-workspace prefill (Re-speak, Use as voice, Match delivery, Open in Speak, Remix).
  $effect(() => {
    const intent = handoff.speak;
    const doc = d;
    if (!intent || !doc) return;
    handoff.speak = null;
    untrack(() => apply(intent, doc));
  });

  function apply(intent: SpeakIntent, doc: SpeakDoc) {
    if (intent.script !== undefined) {
      if (intent.insert && editor) editor.insertAtCaret(intent.script);
      else if (intent.insert && doc.script.trim()) doc.script = `${doc.script.trimEnd()} ${intent.script}`;
      else doc.script = intent.script;
    }
    if (intent.voiceRefs?.length) doc.voiceRefs = intent.voiceRefs;
    if (intent.instructions !== undefined) {
      doc.instructions = intent.instructions;
      doc.instructionsFrom = intent.instructionsFrom ?? null;
    }
    if (intent.pauses !== undefined) doc.pauses = intent.pauses;
    if (intent.seed !== undefined) {
      doc.seedMode = 'locked';
      doc.lockedSeed = intent.seed;
    }
    if (intent.variation !== undefined) doc.variation = intent.variation;
    if (intent.sampling !== undefined) doc.sampling = { ...intent.sampling };
    if (intent.variations !== undefined) doc.variations = Math.min(4, Math.max(1, intent.variations));
    if (intent.maxSeconds !== undefined) doc.maxSeconds = intent.maxSeconds;
  }

  function primary() {
    if (!generateBlock) generate();
  }

  // ⌘↵ runs Generate; 1–4 audition a take of the newest generation, S stars the auditioned take.
  $effect(() => {
    const onPrimary = () => primary();
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat || isTextField(e.target)) return;
      if (document.querySelector('dialog[open]')) return;
      const doc = handle?.doc?.data;
      if (!doc) return;
      if (/^[1-4]$/.test(e.key)) {
        const take = doc.generations[0]?.takes[Number(e.key) - 1];
        if (!take?.clipId) return;
        e.preventDefault();
        audition(take.clipId);
      } else if ((e.key === 's' || e.key === 'S') && live.auditioned) {
        e.preventDefault();
        starAuditioned();
      }
    };
    window.addEventListener(PRIMARY_EVENT, onPrimary);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(PRIMARY_EVENT, onPrimary);
      window.removeEventListener('keydown', onKey);
    };
  });

  function onPauseInserted() {
    if (!d || d.pauses) return;
    d.pauses = true;
    toast(PAUSE_TOAST);
  }

  async function onScriptDrop(m: Material) {
    try {
      const r = await dropToScript(m);
      if (!r.text) return;
      editor?.insertAtCaret(r.text);
      if (r.pauses) onPauseInserted();
    } catch (e) {
      reportError(e);
    }
  }

  function insertInstructions(text: string) {
    if (!d) return;
    const el = instructionsInput;
    const focused = el && document.activeElement === el;
    const start = focused ? (el.selectionStart ?? d.instructions.length) : d.instructions.length;
    const end = focused ? (el.selectionEnd ?? start) : start;
    const before = d.instructions.slice(0, start);
    const after = d.instructions.slice(end);
    d.instructions = `${before}${before && !/\s$/.test(before) ? ' ' : ''}${text}${after && !/^\s/.test(after) ? ' ' : ''}${after}`;
  }

  async function onInstructionsDrop(m: Material) {
    if (!d) return;
    if (m.kind === 'text') {
      insertInstructions(m.text);
      return;
    }
    matching = true;
    try {
      const text = await dropToInstructions(m);
      d.instructions = text;
      d.instructionsFrom = getClipMeta(m.clipId)?.name ?? 'a clip';
    } catch (e) {
      reportError(e);
    } finally {
      matching = false;
    }
  }

  async function matchFrom(clipId: string) {
    if (!d) return;
    const name = getClipMeta(clipId)?.name ?? 'a clip';
    matching = true;
    try {
      const text = await runJob('chat', `Match delivery · ${name}`, (signal) =>
        matchDelivery(clipId, signal, { record: { instrument: 'match-delivery', options: {}, input: { clipId } } }),
      );
      d.instructions = text;
      d.instructionsFrom = name;
    } catch (e) {
      reportError(e, () => void matchFrom(clipId));
    } finally {
      matching = false;
    }
  }

  async function editBySentence() {
    if (!d) return;
    splitting = true;
    try {
      const plan = sentencePlan(d.script, voiceLabel(firstRef), lang);
      const member = castMember(plan.castName, $state.snapshot(firstRef) as VoiceRef, 0);
      const instructions = d.instructions.trim();
      const lines = plan.lines.map((t) => newLine(member.id, t, instructions ? { instructions } : {}));
      const id = await createDialogue(plan.title, {
        cast: [member],
        lines,
        gapMs: 150,
        pauses: d.pauses,
        checkTakes: true,
        variation: d.variation,
        sampling: { ...d.sampling },
      });
      go(`/dialogue/${id}`);
    } catch (e) {
      reportError(e);
    } finally {
      splitting = false;
    }
  }
</script>

<WorkspaceHeader title="Speak" description="Turn text into speech in any voice. Clone from a clip, describe a style, mark pauses." />

{#if d}
  <div class="cols speak">
    <div class="stack left">
      <div class="field" use:droptarget={{ label: 'Transcribe into the script', accepts: ['clip', 'text'], onDrop: onScriptDrop }}>
        <label class="label" for="speak-script">Script</label>
        <TagEditor
          bind:this={editor}
          bind:value={d.script}
          id="speak-script"
          label="Script"
          {voiceCount}
          rows={7}
          placeholder="Type what to say. Type [ for pauses, speakers and sounds."
          {onPauseInserted}
        />
      </div>

      <div class="field voice">
        <span class="label" aria-hidden="true">Voice</span>
        <VoicePicker bind:refs={d.voiceRefs} label="Voice" />
      </div>

      <div class="field">
        <label class="label" for="speak-instructions">Instructions</label>
        <div class="row instr">
          <div class="grow" use:droptarget={{ label: 'Match this delivery', accepts: ['clip', 'text'], onDrop: onInstructionsDrop }}>
            <input
              bind:this={instructionsInput}
              id="speak-instructions"
              class="input"
              maxlength={MAX_SCRIPT}
              placeholder="Describe a voice or delivery, e.g. a calm, low narrator"
              bind:value={d.instructions}
              oninput={() => d && (d.instructionsFrom = null)}
            />
          </div>
          <button type="button" class="btn" disabled={matching || !ready} onclick={() => (chooserOpen = true)}>
            {matching ? 'Matching…' : 'Match delivery…'}
          </button>
        </div>
        {#if d.instructionsFrom}
          <div class="row from">
            <span class="chip on"
              >from {d.instructionsFrom}
              <button type="button" class="chip-x" aria-label="Clear the matched-from label" onclick={() => d && (d.instructionsFrom = null)}
                ><X size={12} strokeWidth={2} /></button
              ></span
            >
          </div>
        {/if}
      </div>

      <div class="row toggles">
        <Switch bind:checked={d.pauses} label="Pause marks" title="Read [pause] tags as timed gaps" />
        <div class="row variations">
          <span class="label" aria-hidden="true">Variations</span>
          <Segmented
            label="Variations"
            options={[1, 2, 3, 4].map((n) => ({ value: n, label: String(n) }))}
            bind:value={d.variations}
            onchange={(n) => d && n < 2 && (d.bestOfN = false)}
          />
        </div>
        <Switch
          bind:checked={d.bestOfN}
          label="Best of N"
          disabled={d.variations < 2}
          title="Star the take closest to the script once every take is checked"
        />
      </div>

      <div class="tail">
        <SamplingPanel
          kind="audio"
          bind:variation={d.variation}
          bind:sampling={d.sampling}
          bind:seedMode={d.seedMode}
          bind:lockedSeed={d.lockedSeed}
          bind:maxSeconds={d.maxSeconds}
          showMaxSeconds
        />
        <div class="row actions">
          <Tooltip text={generateBlock}>
            <button type="button" class="btn btn-primary generate" disabled={!!generateBlock} onclick={generate}>
              <Sparkles size={18} strokeWidth={1.75} />Generate <span class="kbd">⌘↵</span>
            </button>
          </Tooltip>
          <button type="button" class="btn" aria-pressed={d.grid.open} onclick={() => d && (d.grid.open = !d.grid.open)}>
            <Grid3x3 size={18} strokeWidth={1.75} />Delivery grid
          </button>
          <Tooltip text={sentences < 2 ? 'Needs a script of two or more sentences' : ''}>
            <button type="button" class="btn" disabled={sentences < 2 || splitting} onclick={editBySentence}>
              <Rows3 size={18} strokeWidth={1.75} />Edit by sentence
            </button>
          </Tooltip>
        </div>
      </div>
    </div>

    <div class="stack right">
      {#if d.grid.open}
        <GridPanel bind:grid={d.grid} disabledReason={generateBlock} onrender={renderGrid} onclose={() => d && (d.grid.open = false)} />
      {/if}
      <h2 class="takes-title">Takes</h2>
      {#if roots.length}
        <div class="gens" aria-label="Takes, newest first">
          {#each roots as gen (gen.id)}
            <GenerationView {gen} all={d.generations} {ready} />
          {/each}
        </div>
      {:else}
        <div class="empty">
          <p class="headline">No takes yet</p>
          <p class="muted">Write a script and press Generate. Takes land here, newest first, and on the shelf.</p>
        </div>
      {/if}
    </div>
  </div>
{:else}
  <p class="muted" aria-busy="true">Loading…</p>
{/if}

<ClipChooser bind:open={chooserOpen} title="Match the delivery of…" onpick={(id) => void matchFrom(id)} />

<style>
  .speak {
    align-items: start;
  }
  .left {
    gap: var(--s4);
  }
  .instr {
    flex-wrap: nowrap;
  }
  .instr .input {
    width: 100%;
  }
  .from {
    margin-top: var(--s1);
  }
  .chip-x {
    display: inline-flex;
    padding: 2px;
    margin-right: -6px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: inherit;
  }
  .toggles {
    gap: var(--s5);
  }
  .variations {
    gap: var(--s2);
  }
  .variations .label {
    margin: 0;
  }
  /* Variation, then the actions, then Advanced (the panel's own two parts around our row). */
  .tail {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
  }
  .tail :global(.sampling) {
    display: contents;
  }
  .tail :global(details.advanced) {
    order: 2;
  }
  .actions {
    order: 1;
  }
  .generate .kbd {
    background: transparent;
    color: inherit;
    opacity: 0.7;
  }
  .takes-title {
    font-size: var(--fs-20);
    font-weight: 300;
  }
  .gens {
    display: flex;
    flex-direction: column;
    gap: var(--s5);
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s2);
    padding: var(--s7) var(--s4);
    text-align: center;
  }
  .headline {
    font-size: var(--fs-20);
    font-weight: 300;
    letter-spacing: -0.02em;
  }
  @media (max-width: 759px) {
    .instr {
      flex-wrap: wrap;
    }
    .instr .grow {
      flex: 1 1 100%;
    }
    .generate {
      width: 100%;
    }
    .generate .kbd {
      display: none;
    }
    .actions :global(.tt:first-child) {
      display: flex;
      width: 100%;
    }
  }
</style>
