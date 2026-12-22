<script lang="ts">
  import { Mic, Square } from '@lucide/svelte';
  import { MicError } from '../lib/audio/mic';
  import { Recorder } from '../lib/audio/recorder.svelte';
  import { reportError } from '../lib/errors';

  /**
   * Records from the microphone. While recording it shows the recording dot, a live level meter and the elapsed
   * time; Stop hands the audio to `onRecorded`. Microphone problems show inline.
   */
  let {
    onRecorded,
    label = 'Record',
  }: { onRecorded: (blob: Blob, mime: string, durationS: number) => void | Promise<void>; label?: string } = $props();

  const rec = new Recorder();
  let micError = $state<string | null>(null);
  let starting = $state(false);

  $effect(() => () => {
    if (rec.recording) rec.cancel();
  });

  function clock(s: number): string {
    const m = Math.floor(s / 60);
    const ss = Math.floor(s % 60);
    return `${m}:${String(ss).padStart(2, '0')}`;
  }

  async function start() {
    micError = null;
    starting = true;
    try {
      await rec.start();
    } catch (err) {
      if (err instanceof MicError) micError = err.message;
      else reportError(err);
    } finally {
      starting = false;
    }
  }

  async function finish() {
    const durationS = rec.elapsed;
    try {
      const blob = await rec.stop();
      await onRecorded(blob, blob.type || 'audio/webm', durationS);
    } catch (err) {
      reportError(err);
    }
  }
</script>

<div class="record">
  {#if rec.recording}
    <button type="button" class="btn" onclick={finish} aria-label="Stop recording">
      <span class="rec-dot" aria-hidden="true"></span>
      <Square size={14} strokeWidth={1.75} />
      Stop
    </button>
    <span class="meter" aria-hidden="true"><span class="fill" style:width={`${Math.round(rec.level * 100)}%`}></span></span>
    <span class="mono small" role="timer" aria-label={`Recording, ${Math.floor(rec.elapsed)} seconds`}>{clock(rec.elapsed)}</span>
  {:else}
    <button type="button" class="btn" onclick={start} disabled={starting}>
      <Mic size={18} strokeWidth={1.75} />
      {label}
    </button>
  {/if}
  {#if micError}
    <p class="hint bad" role="alert">{micError}</p>
  {/if}
</div>

<style>
  .record {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s2);
  }
  .rec-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--brand);
    animation: pulse 1.2s var(--ease) infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.35;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .rec-dot {
      animation: none;
    }
  }
  .meter {
    width: 80px;
    height: 6px;
    border-radius: var(--r-pill);
    background: var(--surface-2);
    overflow: hidden;
  }
  .fill {
    display: block;
    height: 100%;
    background: var(--media);
    transition: width var(--t-fast) linear;
  }
  .hint {
    flex-basis: 100%;
    margin: 0;
  }
</style>
