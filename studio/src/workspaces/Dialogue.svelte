<script lang="ts">
  import { ClipboardPaste, Download, FilePlus2, Play, Plus, Save, Sparkles, Square, WandSparkles } from '@lucide/svelte';
  import { onDestroy, untrack } from 'svelte';
  import { go } from '../app/nav';
  import { PRIMARY_EVENT } from '../app/keys';
  import { route } from '../app/router.svelte';
  import { server, statusLabel } from '../lib/api/health.svelte';
  import { slug } from '../lib/audio/files';
  import { exportWav, sequence } from '../lib/audio/mix';
  import { linear } from '../lib/audio/resample';
  import { now, onStop, stop as stopPlayback, streamStart, type LiveHandle } from '../lib/audio/transport.svelte';
  import { wavBlob } from '../lib/audio/wav';
  import { createDialogue, linesFromScript, newLine, type DialogueDoc, type DialogueLine, type LineTake } from '../lib/dialogue';
  import { dropToDialogueRows } from '../lib/drops';
  import { reportError } from '../lib/errors';
  import { FLOW_NEEDS_VOICES, flowBlocked, linesToRender, renderLines, renderNote } from '../lib/flows/dialogue';
  import { droptarget, type Material } from '../lib/material.svelte';
  import { clipPcm, createClip } from '../lib/store/clips.svelte';
  import { listDocs, useDoc } from '../lib/store/docs.svelte';
  import { prefs } from '../lib/store/prefs.svelte';
  import { toast } from '../lib/toasts.svelte';
  import { voices } from '../lib/voices.svelte';
  import Slider from '../components/Slider.svelte';
  import Switch from '../components/Switch.svelte';
  import Tooltip from '../components/Tooltip.svelte';
  import VariationControl from '../components/VariationControl.svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import CastPanel from './dialogue/CastPanel.svelte';
  import DialogueTimeline, { timelineBlocks } from './dialogue/DialogueTimeline.svelte';
  import DraftDialog from './dialogue/DraftDialog.svelte';
  import LineRow from './dialogue/LineRow.svelte';
  import PasteDialog from './dialogue/PasteDialog.svelte';

  /**
   * Dialogue: a cast, lines with takes, and a timeline. `#/dialogue` opens the most recent doc (a new one with the
   * default cast when there is none); `#/dialogue/<docId>` opens that doc. Docs autosave.
   */
  const initialId = route.params.docId ?? null;
  let openedId = $state(initialId);
  const h = useDoc<DialogueDoc>('dialogue', initialId);
  let docs = $state<{ id: string; title: string }[]>([]);
  let creating = false;
  let busy = $state<Record<string, number>>({});
  let draftOpen = $state(false);
  let pasteOpen = $state(false);
  let draggingLine = $state<string | null>(null);
  let dropAt = $state<number | null>(null);

  const doc = $derived(h.doc?.data ?? null);
  const ready = $derived(server.status === 'ready');
  const notReady = $derived(ready ? '' : statusLabel());
  const blocked = $derived(!!doc && doc.flow.enabled && flowBlocked(doc));
  const pending = $derived(doc ? linesToRender(doc) : []);
  const keepers = $derived(doc ? doc.lines.filter((l): l is DialogueLine & { keeperClipId: string } => !!l.keeperClipId) : []);
  const anyBusy = $derived(Object.values(busy).some((n) => n > 0));

  async function refreshDocs() {
    docs = (await listDocs<DialogueDoc>('dialogue')).map((d) => ({ id: d.id, title: d.title }));
  }

  /** Waits (up to 3 s) for the voice list, so a new doc gets the starter cast when it is installed. */
  async function voicesLoaded() {
    for (let i = 0; i < 30 && !voices.loaded; i++) await new Promise((r) => setTimeout(r, 100));
  }

  async function newDoc() {
    await h.flush();
    await voicesLoaded();
    const id = await createDialogue('Untitled dialogue', {});
    go(`/dialogue/${id}`);
  }

  // Route → doc.
  $effect(() => {
    const id = route.params.docId ?? null;
    untrack(() => {
      if (id === openedId) return;
      openedId = id;
      void h.open(id);
    });
  });

  // `#/dialogue` with no doc at all: create one with the default cast.
  $effect(() => {
    if (!h.loaded || h.doc || openedId || creating) return;
    creating = true;
    void (async () => {
      await voicesLoaded();
      const id = await createDialogue('Untitled dialogue', {});
      creating = false;
      if (!openedId) await h.open(id);
    })();
  });

  // The sub-list follows the open doc (and its title).
  $effect(() => {
    void h.doc?.id;
    void h.doc?.title;
    void refreshDocs();
  });

  $effect(() => {
    const f = (e: Event) => {
      if (e.defaultPrevented) return;
      e.preventDefault();
      void renderAll();
    };
    window.addEventListener(PRIMARY_EVENT, f);
    return () => window.removeEventListener(PRIMARY_EVENT, f);
  });

  onDestroy(() => {
    void h.destroy();
  });

  function setBusy(ids: string[], d: number) {
    for (const id of ids) busy[id] = Math.max(0, (busy[id] ?? 0) + d);
  }

  /** Streams the single take being rendered when Autoplay is on. */
  function liveSink(label: string): { onChunk?: (pcm: Float32Array) => void; end: () => void } {
    if (!prefs.autoplay) return { end: () => {} };
    let live: LiveHandle | null = null;
    return {
      onChunk: (pcm) => {
        live ??= streamStart(label);
        live.push(pcm);
      },
      end: () => live?.end(),
    };
  }

  async function render(ids: string[], retry: () => void) {
    const d = doc;
    if (!d || !ids.length) return;
    if (d.flow.enabled && flowBlocked(d)) {
      toast(FLOW_NEEDS_VOICES, { kind: 'bad' });
      return;
    }
    const line = ids.length === 1 ? d.lines.find((l) => l.id === ids[0]) : undefined;
    const sink = liveSink(line ? `Line ${d.lines.indexOf(line) + 1}` : 'Dialogue');
    setBusy(ids, 1);
    try {
      await renderLines(d, ids, { onChunk: sink.onChunk });
    } catch (e) {
      reportError(e, retry);
    } finally {
      sink.end();
      setBusy(ids, -1);
    }
  }

  function renderAll() {
    if (!doc || !ready) return;
    const ids = pending.filter((id) => !busy[id]);
    if (!ids.length) {
      toast('Every line is rendered and up to date');
      return;
    }
    return render(ids, renderAll);
  }

  function renderLine(id: string) {
    const again = () => void renderLine(id);
    return render([id], again);
  }

  async function note(line: DialogueLine, take: LineTake, text: string) {
    const d = doc;
    if (!d) return;
    if (d.flow.enabled && flowBlocked(d)) {
      toast(FLOW_NEEDS_VOICES, { kind: 'bad' });
      return;
    }
    const sink = liveSink(`Line ${d.lines.indexOf(line) + 1} · ${text}`);
    setBusy([line.id], 1);
    try {
      await renderNote(d, line.id, take, text, { onChunk: sink.onChunk });
    } catch (e) {
      reportError(e, () => void note(line, take, text));
    } finally {
      sink.end();
      setBusy([line.id], -1);
    }
  }

  function addLine() {
    if (!doc || !doc.cast.length) return;
    const last = doc.lines[doc.lines.length - 1];
    const i = last ? doc.cast.findIndex((c) => c.id === last.castId) : -1;
    doc.lines.push(newLine(doc.cast[(i + 1) % doc.cast.length].id, ''));
  }

  function deleteLine(line: DialogueLine) {
    if (!doc) return;
    const d = doc;
    const at = d.lines.indexOf(line);
    if (at < 0) return;
    const [removed] = d.lines.splice(at, 1);
    const copy = $state.snapshot(removed) as DialogueLine;
    toast(`Deleted line ${at + 1}`, {
      action: {
        label: 'Undo',
        run: () => d.lines.splice(Math.min(at, d.lines.length), 0, copy),
      },
      timeoutMs: 8000,
    });
  }

  function move(from: number, to: number) {
    if (!doc) return;
    const target = Math.max(0, Math.min(doc.lines.length - 1, to));
    if (target === from) return;
    const [l] = doc.lines.splice(from, 1);
    doc.lines.splice(target, 0, l);
  }

  // Line reordering by HTML5 drag: the list computes the insertion point from the pointer.
  function onListDragOver(e: DragEvent) {
    if (!draggingLine) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[data-line-id]')];
    const i = rows.findIndex((r) => {
      const b = r.getBoundingClientRect();
      return e.clientY < b.top + b.height / 2;
    });
    dropAt = i < 0 ? rows.length : i;
  }

  function onListDrop(e: DragEvent) {
    if (!draggingLine || !doc || dropAt === null) return;
    e.preventDefault();
    const from = doc.lines.findIndex((l) => l.id === draggingLine);
    if (from >= 0) move(from, dropAt > from ? dropAt - 1 : dropAt);
    draggingLine = null;
    dropAt = null;
  }

  async function onDropMaterial(m: Material) {
    const d = doc;
    if (!d) return;
    try {
      const rows = await dropToDialogueRows(m);
      if (!rows.length) return;
      const { cast, lines } = linesFromScript(rows, d.cast);
      d.cast = cast;
      d.lines.push(...lines);
      toast(`Added ${lines.length} line${lines.length === 1 ? '' : 's'}`, { kind: 'ok' });
    } catch (e) {
      reportError(e);
    }
  }

  // Playback of the keepers in sequence: which audio second belongs to which timeline block.
  let seqPlay = $state<{ source: number; segments: { lineId: string; audioStart: number; seconds: number }[] } | null>(null);
  onDestroy(onStop((e) => seqPlay?.source === e.source && (seqPlay = null)));

  async function mix(from = 0) {
    const list = keepers.filter((l) => doc && doc.lines.indexOf(l) >= from);
    const pcms = await Promise.all(list.map((l) => clipPcm(l.keeperClipId)));
    const gap = (doc?.gapMs ?? 250) / 1000;
    let t = 0;
    const segments = list.map((l, i) => {
      const seconds = pcms[i].pcm.length / pcms[i].sr;
      const s = { lineId: l.id, audioStart: t, seconds };
      t += seconds + gap;
      return s;
    });
    return { ...sequence(pcms, gap), segments, ids: list.map((l) => l.keeperClipId) };
  }

  async function playFrom(lineId?: string) {
    if (!doc || !keepers.length) return;
    try {
      const from = lineId ? doc.lines.findIndex((l) => l.id === lineId) : 0;
      const m = await mix(Math.max(0, from));
      if (!m.segments.length) return;
      const live = streamStart(h.doc?.title ?? 'Dialogue');
      live.push(m.sr === 44100 ? m.pcm : linear(m.pcm, m.sr, 44100));
      live.end();
      seqPlay = { source: live.id, segments: m.segments };
    } catch (e) {
      reportError(e);
    }
  }

  async function exportMix() {
    if (!doc || !keepers.length) return;
    try {
      const m = await mix();
      exportWav(m.pcm, m.sr, slug(h.doc?.title ?? 'dialogue'));
    } catch (e) {
      reportError(e);
    }
  }

  async function saveToShelf() {
    const d = doc;
    if (!d || !keepers.length) return;
    try {
      const m = await mix();
      const clip = await createClip({
        kind: 'dialogue',
        name: h.doc?.title,
        blob: wavBlob(m.pcm, m.sr),
        pcm: m.pcm,
        sr: m.sr,
        provenance: {
          route: 'dialogue',
          params: {
            docId: h.doc?.id,
            gapMs: d.gapMs,
            lines: keepers.map((l) => ({ speaker: d.cast.find((c) => c.id === l.castId)?.name ?? '', text: l.text, clipId: l.keeperClipId })),
          },
        },
        sources: m.ids,
      });
      toast(`Saved “${clip.name}” to the shelf`, { kind: 'ok' });
    } catch (e) {
      reportError(e);
    }
  }

  /** Playhead on the timeline: the sequence being played, or a single keeper playing from the transport. */
  const playhead = $derived.by(() => {
    if (!doc) return null;
    const { blocks } = timelineBlocks(doc);
    const at = (lineId: string) => blocks.find((b) => b.lineId === lineId)?.start;
    if (seqPlay && (now.playing || now.position > 0)) {
      const p = now.position;
      const seg = [...seqPlay.segments].reverse().find((s) => p >= s.audioStart) ?? seqPlay.segments[0];
      const start = seg && at(seg.lineId);
      return start === undefined ? null : start + Math.min(p - seg.audioStart, seg.seconds);
    }
    const playing = now.clipId ? doc.lines.find((l) => l.keeperClipId === now.clipId) : undefined;
    const start = playing && at(playing.id);
    return start === undefined || start === null ? null : start + now.position;
  });
</script>

<WorkspaceHeader title="Dialogue" description="Cast voices, write lines, render a conversation one line at a time.">
  {#snippet actions()}
    <Tooltip text={notReady}>
      <button type="button" class="btn" disabled={!doc || !ready} onclick={() => (draftOpen = true)}><WandSparkles size={18} strokeWidth={1.75} /> Draft with the model…</button>
    </Tooltip>
    <button type="button" class="btn" disabled={!doc} onclick={() => (pasteOpen = true)}><ClipboardPaste size={18} strokeWidth={1.75} /> Paste script…</button>
  {/snippet}
</WorkspaceHeader>

<div class="dialogue">
  <nav class="docs" aria-labelledby="docs-head">
    <div class="docs-head">
      <h2 id="docs-head" class="label">Dialogues</h2>
      <button type="button" class="btn sm" onclick={newDoc}><FilePlus2 size={16} strokeWidth={1.75} /> New</button>
    </div>
    <ul>
      {#each docs as d (d.id)}
        <li>
          <a href={`#/dialogue/${d.id}`} aria-current={d.id === h.doc?.id ? 'page' : undefined}>{d.id === h.doc?.id ? h.doc.title : d.title}</a>
        </li>
      {/each}
    </ul>
  </nav>

  {#if doc && h.doc}
    <div class="editor">
      <input class="input title" aria-label="Dialogue title" bind:value={h.doc.title} maxlength="80" />

      <div class="toolbar" role="toolbar" aria-label="Dialogue">
        <Tooltip text={notReady}>
          <button type="button" class="btn btn-primary" disabled={!ready || blocked || !pending.length} onclick={renderAll}>
            <Sparkles size={18} strokeWidth={1.75} /> Render all{pending.length ? ` (${pending.length})` : ''}
          </button>
        </Tooltip>
        {#if seqPlay && now.playing}
          <button type="button" class="btn" onclick={stopPlayback}><Square size={18} strokeWidth={1.75} /> Stop</button>
        {:else}
          <button type="button" class="btn" disabled={!keepers.length} onclick={() => playFrom()}><Play size={18} strokeWidth={1.75} /> Play all</button>
        {/if}
        <button type="button" class="btn" disabled={!keepers.length} onclick={exportMix}><Download size={18} strokeWidth={1.75} /> Export WAV</button>
        <button type="button" class="btn" disabled={!keepers.length} onclick={saveToShelf}><Save size={18} strokeWidth={1.75} /> Save to shelf</button>
        <div class="gap">
          <Slider value={doc.gapMs} label="Gap" min={0} max={1500} step={50} format={(v) => `${v} ms`} onchange={(v) => doc && (doc.gapMs = v ?? 250)} />
        </div>
        <VariationControl bind:variation={doc.variation} bind:sampling={doc.sampling} />
      </div>

      <div class="switches">
        <Switch bind:checked={doc.pauses} label="Pause marks" />
        <Switch bind:checked={doc.checkTakes} label="Check lines" />
        <Switch bind:checked={doc.flow.enabled} label="Flow (experimental): give each line the lines before it as context" />
      </div>
      {#if blocked}<p class="hint warn" role="status">{FLOW_NEEDS_VOICES}: pick a voice that isn’t Default for each cast member.</p>{/if}

      <CastPanel {doc} />

      <section class="lines" aria-label="Lines" use:droptarget={{ label: 'Add as lines', accepts: ['clip', 'text'], onDrop: onDropMaterial }}>
        {#if doc.lines.length}
          <ol ondragover={onListDragOver} ondrop={onListDrop} class:reordering={!!draggingLine}>
            {#each doc.lines as line, i (line.id)}
              {#if dropAt === i && draggingLine}<li class="drop-line" aria-hidden="true"></li>{/if}
              <LineRow
                {doc}
                {line}
                index={i}
                busy={(busy[line.id] ?? 0) > 0}
                disabledReason={notReady || (blocked ? FLOW_NEEDS_VOICES : '')}
                onrender={() => renderLine(line.id)}
                onnote={(take, text) => note(line, take, text)}
                ondelete={() => deleteLine(line)}
                onmove={(delta) => move(i, i + delta)}
                ondragline={(on) => {
                  draggingLine = on ? line.id : null;
                  if (!on) dropAt = null;
                }}
              />
            {/each}
            {#if dropAt === doc.lines.length && draggingLine}<li class="drop-line" aria-hidden="true"></li>{/if}
          </ol>
        {:else}
          <div class="empty">
            <h3>No lines yet</h3>
            <p class="muted">Add a line, paste a script, draft one with the model, or drop a recording here to transcribe it into lines.</p>
          </div>
        {/if}
        <div class="row add">
          <button type="button" class="btn" onclick={addLine}><Plus size={18} strokeWidth={1.75} /> Add line</button>
          {#if anyBusy}<span class="small muted" role="status">Rendering…</span>{/if}
        </div>
        {#if doc.lines.some((l) => l.draft)}
          <p class="small muted footer-note">Drafted by the model: read before you render.</p>
        {/if}
      </section>

      <DialogueTimeline {doc} position={playhead} onplay={(id) => playFrom(id)} />
    </div>

    <DraftDialog bind:open={draftOpen} {doc} />
    <PasteDialog bind:open={pasteOpen} {doc} />
  {:else if h.loaded && openedId}
    <div class="empty">
      <h3>This dialogue no longer exists</h3>
      <button type="button" class="btn" onclick={newDoc}>New dialogue</button>
    </div>
  {/if}
</div>

<style>
  .dialogue {
    display: grid;
    grid-template-columns: 188px minmax(0, 1fr);
    gap: var(--s5);
    align-items: start;
  }
  .docs {
    position: sticky;
    top: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding-right: var(--s3);
    border-right: 1px solid var(--line);
    min-height: 240px;
  }
  .docs-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .docs h2 {
    margin: 0;
  }
  .docs ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .docs a {
    display: block;
    padding: var(--s2) var(--s3);
    border-radius: var(--r-xs);
    color: var(--text-2);
    text-decoration: none;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .docs a:hover {
    background: var(--surface-2);
  }
  .docs a[aria-current='page'] {
    background: var(--surface-2);
    color: var(--text);
    font-weight: 500;
  }
  .editor {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    min-width: 0;
  }
  .title {
    max-width: 420px;
    font-size: var(--fs-16);
    font-weight: 500;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2) var(--s3);
  }
  .gap {
    width: 180px;
  }
  .switches {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2) var(--s5);
  }
  .lines ol {
    container: lines / inline-size;
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s1);
  }
  .drop-line {
    height: 2px;
    background: var(--text-2);
    border-radius: 1px;
  }
  .add {
    margin-top: var(--s2);
    gap: var(--s3);
    align-items: center;
  }
  .footer-note {
    margin: var(--s2) 0 0;
  }
  .empty {
    padding: var(--s5);
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-md);
  }
  .empty h3 {
    margin: 0 0 var(--s1);
    font-weight: 300;
  }
  .empty p {
    margin: 0;
  }
  @media (max-width: 759px) {
    .dialogue {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--s4);
    }
    .docs {
      position: static;
      min-height: 0;
      padding: 0 0 var(--s3);
      border-right: 0;
      border-bottom: 1px solid var(--line);
    }
    .docs ul {
      flex-direction: row;
      overflow-x: auto;
    }
    .docs a {
      min-height: 44px;
      display: flex;
      align-items: center;
    }
    .gap {
      width: 100%;
    }
    .title {
      max-width: none;
    }
  }
</style>
