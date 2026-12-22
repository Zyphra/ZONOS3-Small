<script lang="ts">
  import { Download, Ellipsis, Pause, Pencil, Play, Scissors, Shuffle } from '@lucide/svelte';
  import { go } from '../app/nav';
  import { route } from '../app/router.svelte';
  import ClipMenu from '../components/ClipMenu.svelte';
  import { relTime } from '../components/ClipCard.svelte';
  import MadeBy from '../components/MadeBy.svelte';
  import ThenStrip from '../components/ThenStrip.svelte';
  import Tooltip from '../components/Tooltip.svelte';
  import WaveView from '../components/WaveView.svelte';
  import { server, statusLabel } from '../lib/api/health.svelte';
  import { slug } from '../lib/audio/files';
  import { exportWav } from '../lib/audio/mix';
  import { now as playing, pause, playClip, seek } from '../lib/audio/transport.svelte';
  import { wavBlob } from '../lib/audio/wav';
  import { formatDuration, KIND_HUE, KIND_ICON, KIND_LABEL } from '../lib/clip-kinds';
  import { reportError } from '../lib/errors';
  import { openSound, openSpeak } from '../lib/handoff.svelte';
  import { instrumentsFor, invoke, type InstrumentId } from '../lib/instruments';
  import { focused } from '../lib/material.svelte';
  import { clipPcm, clips, createClip, getClipMeta, rename } from '../lib/store/clips.svelte';
  import type { Region } from '../lib/store/types';
  import { toast } from '../lib/toasts.svelte';
  import DerivedClips from './clip/DerivedClips.svelte';
  import NotesPanel from './clip/NotesPanel.svelte';
  import ProvenancePanel from './clip/ProvenancePanel.svelte';
  import { remixIntent } from './clip/remix';

  /**
   * #/clip/<id>: one clip with its large Wave | Spectrum view (select a region to crop it or run instruments on it),
   * Then…, provenance, the instrument chain that made it, the clips made from it, and its notes.
   */
  const id = $derived(route.params.clipId ?? '');
  const clip = $derived(getClipMeta(id));
  /** The clip instruments offered under a region; the rest are under More. */
  const REGION_INSTRUMENTS = instrumentsFor('clip').slice(0, 4);

  let selection = $state<Region | null>(null);
  let menuOpen = $state(false);
  let regionMenuOpen = $state(false);
  let menuBtn = $state<HTMLButtonElement>();
  let moreBtn = $state<HTMLButtonElement>();
  let renaming = $state(false);
  let draft = $state('');
  let cropping = $state(false);
  let clock = $state(Date.now());

  const isPlaying = $derived(playing.clipId === id && playing.playing);
  const position = $derived(playing.clipId === id ? playing.position : null);
  const remix = $derived(clip ? remixIntent(clip) : null);
  const ready = $derived(server.status === 'ready');
  const region = $derived(selection && selection.end - selection.start > 0.05 ? selection : null);

  $effect.pre(() => {
    void id;
    selection = null;
    renaming = false;
  });

  $effect(() => {
    const t = setInterval(() => (clock = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  // The palette acts on this clip (and its region) while the page is open.
  $effect(() => {
    if (!clip) return;
    focused.material = { kind: 'clip', clipId: clip.id, region: region ? { ...region } : undefined };
    focused.label = clip.name;
  });

  function togglePlay() {
    if (isPlaying) pause();
    else void playClip(id, region?.start ?? 0).catch(reportError);
  }

  function onSeek(t: number) {
    if (playing.clipId === id) seek(t);
    else void playClip(id, t).catch(reportError);
  }

  async function downloadWav() {
    if (!clip) return;
    try {
      const { pcm, sr } = await clipPcm(id);
      exportWav(pcm, sr, slug(clip.name));
    } catch (err) {
      reportError(err);
    }
  }

  function doRemix() {
    if (!remix) return;
    if (remix.to === 'speak') openSpeak(remix.intent);
    else openSound(remix.intent);
  }

  function startRename() {
    if (!clip) return;
    draft = clip.name;
    renaming = true;
  }

  function commitRename() {
    if (!renaming) return;
    renaming = false;
    void rename(id, draft);
  }

  function autofocus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  async function crop() {
    const r = region;
    if (!clip || !r) return;
    cropping = true;
    try {
      const { pcm, sr } = await clipPcm(id);
      const part = pcm.slice(Math.round(r.start * sr), Math.round(r.end * sr));
      const made = await createClip({
        kind: 'stitch',
        name: `${clip.name} · ${r.start.toFixed(1)}–${r.end.toFixed(1)} s`,
        blob: wavBlob(part, sr),
        mime: 'audio/wav',
        pcm: part,
        sr,
        provenance: { route: 'crop', params: { source: { clipId: id }, region: { start: r.start, end: r.end } } },
        sources: [id],
      });
      toast(`Cropped to “${made.name}”`, { kind: 'ok', action: { label: 'Open', run: () => go(`/clip/${made.id}`) } });
    } catch (err) {
      reportError(err);
    } finally {
      cropping = false;
    }
  }

  function runOnRegion(inst: InstrumentId, anchor: HTMLElement) {
    if (!region) return;
    void invoke(inst, { kind: 'clip', clipId: id, region: { ...region } }, anchor);
  }
</script>

{#if clip}
  {@const Icon = KIND_ICON[clip.kind]}
  <header class="ws-head detail-head">
    <div class="title">
      <div class="name-row">
        <span class="kind" style:color={KIND_HUE[clip.kind]} title={KIND_LABEL[clip.kind]}><Icon size={22} strokeWidth={1.75} /></span>
        {#if renaming}
          <input
            class="input name-input"
            aria-label="Clip name"
            bind:value={draft}
            use:autofocus
            onblur={commitRename}
            onkeydown={(e) => {
              if (e.key === 'Enter') commitRename();
              if (e.key === 'Escape') renaming = false;
            }}
          />
        {:else}
          <h1>{clip.name}</h1>
          <button type="button" class="icon-btn sm" aria-label="Rename clip" title="Rename" onclick={startRename}>
            <Pencil size={16} strokeWidth={1.75} />
          </button>
        {/if}
      </div>
      <p>
        {KIND_LABEL[clip.kind]} · <span class="mono">{formatDuration(clip.duration)}</span> · made {relTime(clip.created, clock)}
      </p>
    </div>
    <div class="actions">
      <button type="button" class="btn" onclick={togglePlay}>
        {#if isPlaying}<Pause size={18} strokeWidth={1.75} />Pause{:else}<Play size={18} strokeWidth={1.75} />Play{/if}
      </button>
      <button type="button" class="btn" onclick={downloadWav}><Download size={18} strokeWidth={1.75} />Download WAV</button>
      {#if remix}
        <button type="button" class="btn" title={`Open ${remix.to === 'speak' ? 'Speak' : 'Sound'} with this clip’s settings`} onclick={doRemix}>
          <Shuffle size={18} strokeWidth={1.75} />Remix
        </button>
      {/if}
      <button
        type="button"
        class="icon-btn"
        aria-label={`Actions for ${clip.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        bind:this={menuBtn}
        onclick={() => (menuOpen = !menuOpen)}><Ellipsis size={18} strokeWidth={1.75} /></button
      >
    </div>
  </header>

  <div class="cols">
    <div class="stack main">
      <section class="panel wave" aria-label="Waveform">
        <p class="region small" aria-live="polite">
          {#if region}
            <span class="strong">Region <span class="mono">{region.start.toFixed(1)}–{region.end.toFixed(1)} s</span></span>
          {:else}
            <span class="muted">Drag across the audio to select a region.</span>
          {/if}
        </p>
        <WaveView clipId={id} surface="clip" height={140} {position} {onSeek} selectable bind:selection />
        {#if region}
          <div class="row region-actions" role="group" aria-label="Region actions">
            <button type="button" class="btn sm" disabled={cropping} onclick={crop}><Scissors size={16} strokeWidth={1.75} />Crop to new clip</button>
            {#each REGION_INSTRUMENTS as inst (inst.id)}
              <Tooltip text={ready ? '' : statusLabel()}>
                <button type="button" class="btn sm" disabled={!ready} onclick={(e) => runOnRegion(inst.id, e.currentTarget)}>
                  <span class="icon" style:color={inst.hue}><inst.icon size={16} strokeWidth={1.75} /></span>
                  {inst.label}
                </button>
              </Tooltip>
            {/each}
            <button
              type="button"
              class="btn sm"
              aria-haspopup="menu"
              aria-expanded={regionMenuOpen}
              bind:this={moreBtn}
              onclick={() => (regionMenuOpen = !regionMenuOpen)}>More…</button
            >
          </div>
        {/if}
      </section>
      <ThenStrip material={{ kind: 'clip', clipId: id }} resultLabel={clip.name} />
      <MadeBy clipId={id} />
      <NotesPanel {clip} now={clock} />
    </div>
    <div class="stack side">
      <ProvenancePanel {clip} />
      <DerivedClips clipId={id} now={clock} />
    </div>
  </div>

  <ClipMenu clipId={id} anchor={menuBtn} bind:open={menuOpen} />
  {#if region}
    <ClipMenu clipId={id} anchor={moreBtn} bind:open={regionMenuOpen} region={{ ...region }} />
  {/if}
{:else if clips.loaded}
  <div class="missing">
    <h1>This clip isn't on this device.</h1>
    <p class="muted">It may have been deleted, or it lives in another browser. Import a library zip in Settings to bring clips over.</p>
    <div class="row">
      <a class="btn" href="#/shelf">Open the shelf</a>
      <a class="btn btn-ghost" href="#/settings">Settings</a>
    </div>
  </div>
{:else}
  <p class="muted" role="status">Loading clip…</p>
{/if}

<style>
  .detail-head {
    flex-wrap: wrap;
  }
  .detail-head .title {
    flex: 1 1 320px;
    min-width: 0;
  }
  .name-row {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
  }
  /* The phone header hides workspace titles; a clip's name is the page's content, so it stays. */
  .name-row h1 {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .kind {
    display: inline-flex;
    flex: none;
  }
  .name-input {
    font-size: var(--fs-20);
    min-width: min(480px, 70vw);
  }
  .main,
  .side {
    gap: var(--s4);
    min-width: 0;
  }
  .wave {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding: var(--s4) var(--s5);
  }
  .wave {
    position: relative;
  }
  .region {
    position: absolute;
    top: calc(var(--s4) + 6px);
    left: var(--s5);
    margin: 0;
  }
  .strong {
    font-weight: 500;
  }
  .region-actions {
    gap: var(--s2);
  }
  .icon {
    display: inline-flex;
  }
  .missing {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    padding-top: var(--s6);
  }
  .missing h1 {
    display: block;
    font-size: var(--fs-28);
  }
  @media (max-width: 759px) {
    .name-row h1 {
      font-size: var(--fs-20);
    }
    .region {
      position: static;
    }
  }
</style>
