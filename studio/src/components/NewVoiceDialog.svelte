<script lang="ts">
  import { FolderOpen, Upload } from '@lucide/svelte';
  import { ApiError } from '../lib/api/client';
  import { server, statusLabel } from '../lib/api/health.svelte';
  import { transcribe } from '../lib/api/text';
  import { formatDuration, KIND_HUE, KIND_ICON, KIND_LABEL } from '../lib/clip-kinds';
  import { reportError } from '../lib/errors';
  import type { VoicesIntent } from '../lib/handoff.svelte';
  import { runJob } from '../lib/jobs.svelte';
  import { droptarget, type Material } from '../lib/material.svelte';
  import { clipAudio, clips, createClip, getClipMeta } from '../lib/store/clips.svelte';
  import type { ClipMeta, Region } from '../lib/store/types';
  import { stripTags } from '../lib/text/tags';
  import { toast } from '../lib/toasts.svelte';
  import { addVoice, voices } from '../lib/voices.svelte';
  import { clock, defaultRegion, durationHint, nameProblem, sentRegion } from '../workspaces/voices/logic';
  import ClipChooser from './ClipChooser.svelte';
  import Modal from './Modal.svelte';
  import RecordButton from './RecordButton.svelte';
  import Segmented from './Segmented.svelte';
  import Switch from './Switch.svelte';
  import Tooltip from './Tooltip.svelte';
  import WaveView from './WaveView.svelte';

  /**
   * New voice: pick a source clip (record, upload, shelf clip or take), select the region to clone (default the
   * first 20 s), name it, check the auto-filled transcript, confirm permission, and register it on the server.
   * Open it with `show(intent?)`.
   */
  type Source = 'record' | 'upload' | 'shelf' | 'take';
  const SOURCES: { value: Source; label: string }[] = [
    { value: 'record', label: 'Record' },
    { value: 'upload', label: 'Upload' },
    { value: 'shelf', label: 'Shelf clip' },
    { value: 'take', label: 'Take' },
  ];

  const uid = Math.random().toString(36).slice(2, 9);
  let open = $state(false);
  let source = $state<Source>('record');
  let clipId = $state<string | null>(null);
  let selection = $state<Region | null>(null);
  /** The clip whose region has been initialised (intent region, else the first 20 s). */
  let regionFor = $state<string | null>(null);
  let intentRegion: Region | undefined;
  let name = $state('');
  /** A name the server answered 409 for. */
  let takenOnServer = $state<string | null>(null);
  let refText = $state('');
  let autoTranscribe = $state(true);
  let transcribing = $state(false);
  let retryTick = $state(0);
  let description = $state('');
  let consent = $state(false);
  let saving = $state(false);
  let choosing = $state(false);
  let uploading = $state(false);
  let fileError = $state<string | null>(null);
  let fileInput = $state<HTMLInputElement>();

  const meta = $derived(clipId ? getClipMeta(clipId) : undefined);
  const missing = $derived(!!clipId && clips.loaded && !meta);
  const region = $derived<Region | null>(meta ? (selection ?? { start: 0, end: meta.duration }) : null);
  const length = $derived(region ? region.end - region.start : 0);
  const hint = $derived(region ? durationHint(length) : null);
  const taken = $derived([...voices.list.map((v) => v.name), ...(takenOnServer ? [takenOnServer] : [])]);
  const problem = $derived(nameProblem(name.trim(), taken));
  const ready = $derived(server.status === 'ready');
  const canSave = $derived(!!meta && !!region && length >= 1 && !problem && consent && !saving && !transcribing && ready);

  /** Opens the dialog, fresh, optionally prefilled from a handoff (Make voice…, Save as voice, a drop). */
  export function show(intent?: VoicesIntent) {
    clipId = null;
    selection = null;
    regionFor = null;
    intentRegion = intent?.region;
    name = '';
    takenOnServer = null;
    refText = intent?.refText ?? '';
    autoTranscribe = !intent?.refText;
    transcribing = false;
    description = intent?.description ?? '';
    consent = false;
    saving = false;
    fileError = null;
    source = 'record';
    if (intent?.clipId) {
      const m = getClipMeta(intent.clipId);
      source = m?.kind === 'speech' ? 'take' : 'shelf';
      clipId = intent.clipId;
    }
    open = true;
  }

  /** The clip the dialog is open on (null when closed): lets a late `?new=<id>` skip a dialog already showing it. */
  export function openClip(): string | null {
    return open ? clipId : null;
  }

  function setClip(id: string) {
    clipId = id;
    selection = null;
    regionFor = null;
    intentRegion = undefined;
    fileError = null;
    if (!refText.trim()) autoTranscribe = true;
  }

  // Start each newly chosen clip on its default region, once its metadata is available.
  $effect(() => {
    if (!clipId || !meta || regionFor === clipId) return;
    selection = intentRegion ?? defaultRegion(meta.duration);
    regionFor = clipId;
  });

  // Fill the transcript from the region (debounced while the region is being dragged).
  $effect(() => {
    void retryTick;
    if (!open || !autoTranscribe || !clipId || !region || regionFor !== clipId) return;
    const r = sentRegion(region);
    if (r.end - r.start < 1) return;
    const id = clipId;
    const mine = new AbortController();
    const timer = setTimeout(() => void fillTranscript(id, r, mine.signal), 400);
    return () => {
      clearTimeout(timer);
      mine.abort();
      transcribing = false;
    };
  });

  async function fillTranscript(id: string, r: Region, mine: AbortSignal) {
    transcribing = true;
    try {
      const res = await runJob('transcribe', 'Transcribe voice sample', async (signal) => {
        const both = AbortSignal.any([signal, mine]);
        return transcribe(await clipAudio(id, 'analysis', r), { speakerLabels: false }, undefined, both);
      });
      if (!mine.aborted) refText = stripTags(res.text).replace(/\s+/g, ' ').trim();
    } catch (err) {
      if (!mine.aborted) reportError(err, () => retryTick++);
    } finally {
      if (!mine.aborted) transcribing = false;
    }
  }

  function onRefInput() {
    // The user's own words win: stop following the region.
    autoTranscribe = false;
  }

  async function upload(file: File) {
    uploading = true;
    fileError = null;
    try {
      const c = await createClip({
        kind: 'upload',
        name: file.name.replace(/\.[^./]+$/, '') || file.name,
        blob: file,
        mime: file.type || 'application/octet-stream',
        provenance: { route: 'upload', params: { filename: file.name } },
      });
      setClip(c.id);
    } catch {
      fileError = `Couldn't read ${file.name} as audio.`;
    } finally {
      uploading = false;
    }
  }

  function onFileInput(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void upload(file);
  }

  async function recorded(blob: Blob, mime: string) {
    try {
      const c = await createClip({ kind: 'recording', blob, mime, provenance: { route: 'record', params: {} } });
      setClip(c.id);
    } catch (err) {
      reportError(err);
    }
  }

  function onDrop(m: Material) {
    if (m.kind !== 'clip') return;
    const kind = getClipMeta(m.clipId)?.kind;
    source = kind === 'speech' ? 'take' : 'shelf';
    setClip(m.clipId);
    if (m.region) {
      intentRegion = m.region;
      regionFor = null;
    }
  }

  async function submit() {
    const n = name.trim();
    if (!canSave || !clipId || !region) return;
    const id = clipId;
    const r = sentRegion(region);
    saving = true;
    try {
      await runJob('voice', `Save voice ${n}`, async (signal) =>
        addVoice(n, await clipAudio(id, 'reference', r), refText.trim(), { description: description.trim() || undefined, sourceClipId: id }, signal),
      );
      open = false;
      toast(`Voice ${n} saved`, { kind: 'ok' });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) takenOnServer = n;
      else reportError(err, () => void submit());
    } finally {
      saving = false;
    }
  }

  const takeFilter = (c: ClipMeta) => c.kind === 'speech';
  const showNameError = $derived(!!problem && name.length > 0);
</script>

<Modal bind:open title="New voice" width={640}>
  <div class="nv">
    <div class="field">
      <span class="label" id={`nv-src-${uid}`}>Source</span>
      <div class="src-row">
        <Segmented options={SOURCES} bind:value={source} label="Source" />
        <div class="src-ctl" aria-labelledby={`nv-src-${uid}`} role="group">
          {#if source === 'record'}
            <RecordButton onRecorded={recorded} />
          {:else if source === 'upload'}
            <button type="button" class="btn" disabled={uploading} onclick={() => fileInput?.click()}>
              <Upload size={18} strokeWidth={1.75} />
              {uploading ? 'Reading audio…' : 'Upload audio file'}
            </button>
          {:else}
            <button type="button" class="btn" onclick={() => (choosing = true)}>
              <FolderOpen size={18} strokeWidth={1.75} />
              {source === 'take' ? 'Choose a take' : 'Choose from shelf'}
            </button>
          {/if}
        </div>
      </div>
      <input bind:this={fileInput} class="sr-only" type="file" accept="audio/*,video/*" tabindex="-1" aria-label="Audio file" onchange={onFileInput} />
      {#if fileError}<p class="hint bad" role="alert">{fileError}</p>{/if}
    </div>

    <div class="wave" use:droptarget={{ label: 'Use this clip', accepts: ['clip'], onDrop }}>
      {#if meta && clipId}
        {@const Icon = KIND_ICON[meta.kind]}
        <div class="clip">
          <span class="icon" style:color={KIND_HUE[meta.kind]}><Icon size={18} strokeWidth={1.75} /></span>
          <span class="clip-name">{meta.name}</span>
          <span class="faint small">{KIND_LABEL[meta.kind]} · <span class="mono">{formatDuration(meta.duration)}</span></span>
        </div>
        <WaveView {clipId} surface="new-voice" height={80} selectable bind:selection />
        <div class="ticks mono faint small"><span>0:00</span><span>{clock(meta.duration)}</span></div>
        {#if region}
          <p class="small region" aria-live="polite">
            <span>Region <span class="mono">{clock(region.start)}–{clock(region.end)} · {length.toFixed(1)} s</span></span>
            {#if hint}
              <span class={`hint ${hint.level === 'info' ? '' : hint.level}`}>{hint.text}</span>
            {/if}
          </p>
        {/if}
      {:else}
        <p class="empty muted">
          {missing ? 'The clip is no longer on the shelf.' : 'Record, upload or choose a clip with 5–30 s of clean speech, or drop one here.'}
        </p>
      {/if}
    </div>

    <div class="field">
      <label class="label" for={`nv-name-${uid}`}>Name</label>
      <input
        id={`nv-name-${uid}`}
        class="input"
        bind:value={name}
        autocomplete="off"
        spellcheck="false"
        aria-invalid={showNameError}
        aria-describedby={`nv-name-hint-${uid}`}
        placeholder="e.g. ana_narrator"
      />
      <p id={`nv-name-hint-${uid}`} class="hint" class:bad={showNameError} aria-live="polite">
        {showNameError ? `! ${problem}` : 'Letters, numbers, _ and - only, up to 64 characters'}
      </p>
    </div>

    <div class="field">
      <div class="ref-head">
        <label class="label" for={`nv-ref-${uid}`}>Transcript of the clip</label>
        <Switch bind:checked={autoTranscribe} label="Transcribe region" />
      </div>
      <textarea id={`nv-ref-${uid}`} class="textarea" rows="3" bind:value={refText} oninput={onRefInput} aria-describedby={`nv-ref-hint-${uid}`}></textarea>
      <p id={`nv-ref-hint-${uid}`} class="hint" aria-live="polite">
        {transcribing ? 'Transcribing the region…' : 'Filled by transcribing the region. Edit it if anything is wrong.'}
      </p>
    </div>

    <div class="field">
      <label class="label" for={`nv-desc-${uid}`}>Description (optional)</label>
      <input id={`nv-desc-${uid}`} class="input" bind:value={description} maxlength="200" />
    </div>

    <label class="consent">
      <input type="checkbox" bind:checked={consent} required />
      <span>I have permission to clone this voice</span>
    </label>
  </div>

  {#snippet footer()}
    <button type="button" class="btn" onclick={() => (open = false)}>Cancel</button>
    <Tooltip text={ready ? '' : statusLabel()}>
      <button type="button" class="btn btn-primary" disabled={!canSave} onclick={submit}>
        {saving ? 'Creating…' : 'Create voice'}
      </button>
    </Tooltip>
  {/snippet}
</Modal>

<ClipChooser
  bind:open={choosing}
  title={source === 'take' ? 'Choose a take' : 'Choose a clip'}
  filter={source === 'take' ? takeFilter : undefined}
  onpick={setClip}
/>

<style>
  .nv {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
  }
  .src-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s3);
  }
  .src-ctl {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  .wave {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding: var(--s3);
    border: 1px solid var(--line);
    border-radius: var(--r-md);
    background: var(--surface);
  }
  .clip {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
  }
  .icon {
    display: inline-flex;
  }
  .clip-name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .ticks {
    display: flex;
    justify-content: space-between;
  }
  .region {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
    margin: 0;
  }
  .region .hint {
    margin: 0;
  }
  .empty {
    margin: 0;
    padding: var(--s4) 0;
    text-align: center;
  }
  .field .hint {
    margin: 0;
  }
  .ref-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s3);
  }
  .consent {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 36px;
    cursor: pointer;
  }
  .consent input {
    width: 18px;
    height: 18px;
    accent-color: var(--text);
  }
  @media (max-width: 759px) {
    .consent {
      min-height: 44px;
    }
  }
</style>
