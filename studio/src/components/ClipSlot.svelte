<script lang="ts">
  import { FolderOpen, Upload, X } from '@lucide/svelte';
  import { formatDuration, KIND_HUE, KIND_ICON, KIND_LABEL } from '../lib/clip-kinds';
  import { reportError } from '../lib/errors';
  import { droptarget, type Material } from '../lib/material.svelte';
  import { clips, createClip, getClipMeta } from '../lib/store/clips.svelte';
  import ClipChooser from './ClipChooser.svelte';
  import RecordButton from './RecordButton.svelte';
  import Waveform from './Waveform.svelte';

  /**
   * A clip input: drop a shelf clip or an audio file, upload, record, or choose from the shelf. Uploads and
   * recordings become shelf clips (kind `upload` with the original bytes, kind `recording`).
   */
  type Source = 'record' | 'upload' | 'shelf';
  let {
    clipId = $bindable(null),
    label,
    accept = ['record', 'upload', 'shelf'],
    dropLabel = 'Use this clip',
    onchange,
  }: {
    clipId?: string | null;
    label: string;
    accept?: Source[];
    dropLabel?: string;
    onchange?: (id: string | null) => void;
  } = $props();

  const uid = Math.random().toString(36).slice(2, 9);
  const meta = $derived(clipId ? getClipMeta(clipId) : undefined);
  const missing = $derived(!!clipId && clips.loaded && !meta);
  let changing = $state(false);
  let choosing = $state(false);
  let busy = $state(false);
  let fileError = $state<string | null>(null);
  let fileInput = $state<HTMLInputElement>();

  function set(id: string | null) {
    clipId = id;
    changing = false;
    fileError = null;
    onchange?.(id);
  }

  function onDrop(m: Material) {
    if (m.kind === 'clip') set(m.clipId);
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

  /** Accepts audio files dragged in from the OS (material drops are handled by `droptarget`). */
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
</script>

<div class="clip-slot" role="group" aria-labelledby={`cs-${uid}`}>
  <span id={`cs-${uid}`} class="label">{label}</span>
  <div class="box" class:filled={meta && !changing} use:droptarget={{ label: dropLabel, accepts: ['clip'], onDrop }} use:fileDrop>
    {#if meta && !changing}
      {@const Icon = KIND_ICON[meta.kind]}
      <span class="icon" style:color={KIND_HUE[meta.kind]}><Icon size={18} strokeWidth={1.75} /></span>
      <div class="info">
        <span class="name">{meta.name}</span>
        <span class="faint small">{KIND_LABEL[meta.kind]} · <span class="mono">{formatDuration(meta.duration)}</span></span>
      </div>
      <div class="wave"><Waveform peaks={meta.peaks} duration={meta.duration} hue={KIND_HUE[meta.kind]} height={32} /></div>
      <button type="button" class="btn sm" onclick={() => (changing = true)}>Change</button>
      <button type="button" class="icon-btn sm" aria-label={`Clear ${label}`} title="Clear" onclick={() => set(null)}>
        <X size={16} strokeWidth={1.75} />
      </button>
    {:else}
      <div class="empty">
        <p class="muted">{busy ? 'Reading audio…' : 'Drop a clip or audio file'}</p>
        <div class="actions">
          {#if accept.includes('upload')}
            <button type="button" class="btn sm" disabled={busy} onclick={() => fileInput?.click()}>
              <Upload size={16} strokeWidth={1.75} />
              Upload
            </button>
          {/if}
          {#if accept.includes('record')}
            <RecordButton onRecorded={recorded} />
          {/if}
          {#if accept.includes('shelf')}
            <button type="button" class="btn sm" disabled={busy} onclick={() => (choosing = true)}>
              <FolderOpen size={16} strokeWidth={1.75} />
              Choose from shelf
            </button>
          {/if}
          {#if changing}
            <button type="button" class="btn btn-ghost sm" onclick={() => (changing = false)}>Cancel</button>
          {/if}
        </div>
        {#if missing && !changing}
          <p class="hint warn" role="status">The clip is no longer on the shelf.</p>
        {/if}
        {#if fileError}
          <p class="hint bad" role="alert">{fileError}</p>
        {/if}
      </div>
    {/if}
  </div>
  {#if accept.includes('upload')}
    <input bind:this={fileInput} class="sr-only" type="file" accept="audio/*" tabindex="-1" aria-hidden="true" onchange={onFileInput} />
  {/if}
</div>

<ClipChooser bind:open={choosing} title={`Choose ${label.toLocaleLowerCase()}`} onpick={set} />

<style>
  .clip-slot {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
    min-width: 0;
  }
  .box {
    display: flex;
    align-items: center;
    gap: var(--s3);
    min-height: 64px;
    padding: var(--s3) var(--s4);
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-md);
    background: var(--surface);
  }
  .box.filled {
    border-style: solid;
    border-color: var(--line);
  }
  .box:global(.file-over) {
    border-color: var(--text);
    border-style: solid;
  }
  .icon {
    display: inline-flex;
    flex: none;
  }
  .info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 0 1 auto;
  }
  .name {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .wave {
    flex: 1;
    min-width: 80px;
  }
  .empty {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    width: 100%;
  }
  .empty p {
    margin: 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }
</style>
