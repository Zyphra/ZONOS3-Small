<script lang="ts">
  import { FolderOpen, Pause, Play, Upload } from '@lucide/svelte';
  import { tick } from 'svelte';
  import ClipChooser from '../../components/ClipChooser.svelte';
  import RecordButton from '../../components/RecordButton.svelte';
  import WaveView from '../../components/WaveView.svelte';
  import { now, pause, playClip, resume, seek } from '../../lib/audio/transport.svelte';
  import { formatDuration, KIND_HUE, KIND_ICON, KIND_LABEL } from '../../lib/clip-kinds';
  import { reportError } from '../../lib/errors';
  import { droptarget, type Material } from '../../lib/material.svelte';
  import { clips, createClip, getClipMeta } from '../../lib/store/clips.svelte';
  import type { Region } from '../../lib/store/types';
  import { clock } from './format';

  /**
   * Listen's input: drop a shelf clip or an audio file, upload, record, or choose from the shelf. With a clip it shows
   * a large Wave | Spectrum view whose region limits every task.
   */
  let {
    clipId,
    region = $bindable(null),
    onpick,
  }: { clipId: string | null; region?: Region | null; onpick: (id: string) => void } = $props();

  const meta = $derived(clipId ? getClipMeta(clipId) : undefined);
  const missing = $derived(!!clipId && clips.loaded && !meta);
  let changing = $state(false);
  let choosing = $state(false);
  let busy = $state(false);
  let fileError = $state<string | null>(null);
  let fileInput = $state<HTMLInputElement>();
  let recordWrap = $state<HTMLElement>();

  const showInput = $derived(!meta || changing);
  const mine = $derived(!!clipId && now.clipId === clipId);
  const tenths = $derived((meta?.duration ?? 0) < 60);

  function set(id: string) {
    changing = false;
    fileError = null;
    onpick(id);
  }

  /** Opens the file picker (the palette's "Upload audio"). */
  export function openUpload() {
    fileInput?.click();
  }

  /** Starts recording right away (the palette's "New recording"). */
  export async function startRecording() {
    changing = true;
    await tick();
    recordWrap?.querySelector<HTMLButtonElement>('button:not([disabled])')?.click();
  }

  async function upload(file: File) {
    busy = true;
    fileError = null;
    try {
      const c = await createClip({
        kind: 'upload',
        name: file.name.replace(/\.[^./]+$/, '') || file.name,
        blob: file,
        mime: file.type || 'application/octet-stream',
        provenance: { route: 'upload', params: { filename: file.name } },
      });
      set(c.id);
    } catch {
      fileError = `Couldn't read ${file.name} as audio.`;
    } finally {
      busy = false;
    }
  }

  async function recorded(blob: Blob, mime: string) {
    busy = true;
    try {
      const c = await createClip({ kind: 'recording', blob, mime, provenance: { route: 'record', params: {} } });
      set(c.id);
    } catch (err) {
      reportError(err);
    } finally {
      busy = false;
    }
  }

  function onFileInput(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void upload(file);
  }

  function onDrop(m: Material) {
    if (m.kind === 'clip') set(m.clipId);
  }

  /** Accepts audio files dragged in from the OS (material drops go through `droptarget`). */
  function fileDrop(node: HTMLElement) {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      node.classList.add('file-over');
    };
    const leave = (e: DragEvent) => {
      if (!node.contains(e.relatedTarget as Node | null)) node.classList.remove('file-over');
    };
    const drop = (e: DragEvent) => {
      node.classList.remove('file-over');
      const files = e.dataTransfer?.files;
      if (!files?.length) return;
      e.preventDefault();
      const file = [...files].find((f) => !f.type || f.type.startsWith('audio/') || f.type.startsWith('video/'));
      if (file) void upload(file);
      else fileError = 'That is not an audio file.';
    };
    node.addEventListener('dragover', over);
    node.addEventListener('dragenter', over);
    node.addEventListener('dragleave', leave);
    node.addEventListener('drop', drop);
    return {
      destroy() {
        node.removeEventListener('dragover', over);
        node.removeEventListener('dragenter', over);
        node.removeEventListener('dragleave', leave);
        node.removeEventListener('drop', drop);
      },
    };
  }

  function togglePlay() {
    if (!clipId) return;
    if (mine && now.playing) pause();
    else if (mine) resume();
    else playClip(clipId, region?.start ?? 0).catch((err) => reportError(err));
  }

  function onSeek(t: number) {
    if (!clipId) return;
    if (mine) seek(t);
    else playClip(clipId, t).catch((err) => reportError(err));
  }
</script>

<section class="card panel" aria-label="Recording to listen to" use:droptarget={{ label: 'Listen to this', accepts: ['clip'], onDrop }} use:fileDrop>
  {#if meta && !showInput}
    {@const Icon = KIND_ICON[meta.kind]}
    <div class="head">
      <span class="icon" style:color={KIND_HUE[meta.kind]}><Icon size={18} strokeWidth={1.75} /></span>
      <h2 class="name">{meta.name}</h2>
      <span class="faint small">{KIND_LABEL[meta.kind]} · <span class="mono">{formatDuration(meta.duration)}</span></span>
      <span class="grow"></span>
      <button type="button" class="icon-btn" aria-label={mine && now.playing ? 'Pause' : 'Play'} onclick={togglePlay}>
        {#if mine && now.playing}<Pause size={18} strokeWidth={1.75} />{:else}<Play size={18} strokeWidth={1.75} />{/if}
      </button>
      <button type="button" class="btn sm" onclick={() => (changing = true)}>Change clip</button>
    </div>
    <WaveView clipId={meta.id} surface="listen" height={96} position={mine ? now.position : null} {onSeek} selectable bind:selection={region} />
    <div class="foot small">
      <span class="mono faint">0:00</span>
      <span class="region">
        {#if region}
          <span class="muted"
            >Region <span class="mono">{clock(region.start, tenths)}–{clock(region.end, tenths)}</span> · every task uses only this part</span
          >
          <button type="button" class="btn sm" onclick={() => (region = null)}>Clear region</button>
        {:else}
          <span class="faint">Drag across the waveform to limit every task to a part</span>
        {/if}
      </span>
      <span class="grow"></span>
      <span class="mono faint">{clock(meta.duration, tenths)}</span>
    </div>
  {:else}
    <div class="empty">
      <p class="lead">{busy ? 'Reading audio…' : 'Drop a clip or an audio file here, or'}</p>
      <div class="actions">
        <button type="button" class="btn" disabled={busy} onclick={openUpload}>
          <Upload size={18} strokeWidth={1.75} />
          Upload
        </button>
        <span bind:this={recordWrap} class="rec"><RecordButton onRecorded={recorded} /></span>
        <button type="button" class="btn" disabled={busy} onclick={() => (choosing = true)}>
          <FolderOpen size={18} strokeWidth={1.75} />
          Choose from shelf
        </button>
        {#if changing && meta}
          <button type="button" class="btn btn-ghost" onclick={() => (changing = false)}>Cancel</button>
        {/if}
      </div>
      {#if missing}
        <p class="hint warn" role="status">That clip is no longer on the shelf.</p>
      {/if}
      {#if fileError}
        <p class="hint bad" role="alert">{fileError}</p>
      {/if}
    </div>
  {/if}
  <input
    bind:this={fileInput}
    class="sr-only"
    type="file"
    accept="audio/*,video/*"
    tabindex="-1"
    aria-label="Upload audio"
    data-testid="listen-file"
    onchange={onFileInput}
  />
</section>

<ClipChooser bind:open={choosing} title="Choose a recording to listen to" onpick={set} />

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding: var(--s4);
  }
  .card:global(.file-over) {
    outline: 1px dashed var(--line-strong);
    outline-offset: 2px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--s2) var(--s3);
    flex-wrap: wrap;
  }
  .icon {
    display: inline-flex;
  }
  .name {
    font-size: var(--fs-16);
    font-weight: 500;
    letter-spacing: 0;
    line-height: 1.3;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 100%;
  }
  .foot {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s2) var(--s3);
  }
  .region {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s2) var(--s3);
  }
  @media (max-width: 759px) {
    .region {
      order: 3;
      flex-basis: 100%;
    }
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s3);
    padding: var(--s5) var(--s3);
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-md);
    text-align: center;
  }
  .lead {
    margin: 0;
    color: var(--text-2);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: var(--s2);
  }
  .rec {
    display: inline-flex;
  }
  .hint {
    margin: 0;
  }
</style>
