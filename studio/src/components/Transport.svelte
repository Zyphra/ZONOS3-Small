<script lang="ts">
  import { Download, Pause, Play, Square, SquareArrowOutUpRight } from '@lucide/svelte';
  import { go } from '../app/nav';
  import { download, slug } from '../lib/audio/files';
  import { now, pause, resume, seek, stop } from '../lib/audio/transport.svelte';
  import { wavBlob } from '../lib/audio/wav';
  import { KIND_HUE } from '../lib/clip-kinds';
  import { reportError } from '../lib/errors';
  import { media } from '../lib/media.svelte';
  import { clipPcm, getClipMeta } from '../lib/store/clips.svelte';
  import { getAudio } from '../lib/store/db';
  import Waveform from './Waveform.svelte';

  /**
   * The global player bar (56 px; a 48 px mini bar on phone): what plays, its waveform with playhead and seek (a
   * live indicator while streaming), time, play/pause, stop, download and open clip.
   */

  const meta = $derived(now.clipId ? getClipMeta(now.clipId) : undefined);
  const has = $derived(!!now.clipId || now.streaming || now.duration > 0);
  const duration = $derived(now.duration || meta?.duration || 0);
  const name = $derived(now.label || meta?.name || 'Nothing playing');

  function clock(s: number): string {
    const t = Math.max(0, Math.floor(s));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  }

  async function save() {
    const id = now.clipId;
    const m = id ? getClipMeta(id) : undefined;
    if (!id || !m) return;
    try {
      let blob = await getAudio(id);
      if (!blob || !/wav/.test(m.mime)) {
        const { pcm, sr } = await clipPcm(id);
        blob = wavBlob(pcm, sr);
      }
      download(blob, `${slug(m.name)}.wav`);
    } catch (e) {
      reportError(e);
    }
  }
</script>

<section class="transport bar" class:mini={media.phone} aria-label="Player">
  <button
    type="button"
    class="icon-btn sm ctl"
    aria-label={now.playing ? 'Pause' : 'Play'}
    disabled={!has}
    onclick={() => (now.playing ? pause() : resume())}
  >
    {#if now.playing}<Pause size={16} strokeWidth={1.75} />{:else}<Play size={16} strokeWidth={1.75} />{/if}
  </button>
  {#if !media.phone}
    <button type="button" class="icon-btn sm ctl" aria-label="Stop" disabled={!now.playing && now.position === 0} onclick={stop}>
      <Square size={14} strokeWidth={1.75} />
    </button>
  {/if}

  {#if media.phone}
    <div class="mini-body">
      <span class="name" class:faint={!has} title={name}>{name}</span>
      <div
        class="progress"
        role="progressbar"
        aria-label="Playback position"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(now.position)}
      >
        <span style:width={`${duration > 0 ? Math.min(100, (now.position / duration) * 100) : 0}%`}></span>
      </div>
    </div>
  {:else}
    <span class="name" class:faint={!has} title={name}>{name}</span>
    <div class="wave">
      {#if now.streaming}
        <div class="live small muted" role="status">
          <span class="bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
          Receiving audio · <span class="mono">{now.position.toFixed(1)} s</span>
        </div>
      {:else if meta}
        <Waveform
          peaks={meta.peaks}
          duration={duration}
          hue={KIND_HUE[meta.kind]}
          height={32}
          position={now.position}
          onSeek={seek}
          label={`${duration.toFixed(1)} s of audio: ${meta.name}`}
        />
      {/if}
    </div>
    <span class="time mono small" aria-label="Time">{clock(now.position)} / {clock(duration)}</span>
    <button type="button" class="icon-btn sm" aria-label="Download WAV" title="Download WAV" disabled={!meta} onclick={save}>
      <Download size={16} strokeWidth={1.75} />
    </button>
  {/if}
  <button
    type="button"
    class="icon-btn sm"
    aria-label="Open clip"
    title="Open clip"
    disabled={!meta}
    onclick={() => now.clipId && go(`/clip/${now.clipId}`)}
  >
    <SquareArrowOutUpRight size={16} strokeWidth={1.75} />
  </button>
</section>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: var(--s2);
    padding: 0 var(--s4);
  }
  .ctl {
    border-color: var(--line-strong);
  }
  .name {
    flex: 0 1 240px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
    margin: 0 var(--s2);
  }
  .wave {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
  }
  .time {
    flex: none;
    color: var(--text-2);
    margin: 0 var(--s2);
  }
  .live {
    display: inline-flex;
    align-items: center;
    gap: var(--s2);
  }
  .bars {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    height: 16px;
  }
  .bars i {
    width: 3px;
    height: 100%;
    border-radius: 2px;
    background: var(--text-2);
    animation: eq 0.9s var(--ease) infinite alternate;
  }
  .bars i:nth-child(2) {
    animation-delay: 0.2s;
  }
  .bars i:nth-child(3) {
    animation-delay: 0.4s;
  }
  .bars i:nth-child(4) {
    animation-delay: 0.1s;
  }
  @keyframes eq {
    from {
      transform: scaleY(0.25);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bars i {
      animation: none;
    }
  }
  .mini {
    padding: 0 var(--s3);
  }
  .mini-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .mini .name {
    margin: 0;
    flex: none;
    font-size: var(--fs-13);
  }
  .progress {
    height: 3px;
    border-radius: 2px;
    background: var(--line);
    overflow: hidden;
  }
  .progress span {
    display: block;
    height: 100%;
    background: var(--text-2);
  }
</style>
