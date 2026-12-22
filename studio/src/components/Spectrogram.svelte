<script lang="ts">
  import { spectrogramFor } from '../lib/audio/spectrum-cache';
  import type { Spectrogram } from '../lib/audio/spectrogram';
  import { SPEC_FMIN } from '../lib/audio/spectrogram';
  import type { Region } from '../lib/store/types';

  /**
   * Log-frequency spectrogram on its own dark background (both themes), with the same playhead, seek and region
   * overlay as Waveform. One canvas column per pixel (max over its frames).
   */
  let {
    pcm,
    sampleRate,
    cacheKey,
    duration,
    height = 120,
    position = null,
    onSeek,
    selectable = false,
    selection = null,
    onSelect,
  }: {
    pcm: Float32Array;
    sampleRate: number;
    cacheKey: string;
    duration: number;
    height?: number;
    position?: number | null;
    onSeek?: (t: number) => void;
    selectable?: boolean;
    selection?: Region | null;
    onSelect?: (r: Region | null) => void;
  } = $props();

  const STOPS = [
    [0x0a, 0x0a, 0x0a],
    [0x2c, 0x2d, 0x6e],
    [0x21, 0x91, 0x8c],
    [0x5e, 0xc9, 0x62],
    [0xfd, 0xe7, 0x25],
  ];
  const LUT = (() => {
    const lut = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const p = (i / 255) * (STOPS.length - 1);
      const j = Math.min(STOPS.length - 2, Math.floor(p));
      const f = p - j;
      for (let c = 0; c < 3; c++) lut[i * 3 + c] = STOPS[j][c] + (STOPS[j + 1][c] - STOPS[j][c]) * f;
    }
    return lut;
  })();

  let box = $state<HTMLDivElement>();
  let canvas = $state<HTMLCanvasElement>();
  let width = $state(0);
  let spec = $state<Spectrogram | null>(null);
  let drag: { x0: number; t0: number; moved: boolean } | null = null;

  $effect(() => {
    let live = true;
    spectrogramFor(cacheKey, pcm, sampleRate).then((s) => {
      if (live) spec = s;
    });
    return () => {
      live = false;
    };
  });

  $effect(() => {
    if (!box) return;
    const ro = new ResizeObserver(() => (width = box?.clientWidth ?? 0));
    ro.observe(box);
    width = box.clientWidth;
    return () => ro.disconnect();
  });

  const ticks = $derived(
    [100, 1000, 10000]
      .filter((f) => f > SPEC_FMIN && f < sampleRate / 2)
      .map((f) => ({ f, label: f >= 1000 ? `${f / 1000}k` : `${f}`, y: 1 - Math.log(f / SPEC_FMIN) / Math.log(sampleRate / 2 / SPEC_FMIN) })),
  );

  $effect(() => {
    if (!canvas || !spec || width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(width * dpr));
    const h = Math.max(1, Math.round(height * dpr));
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    if (!g) return;
    const img = g.createImageData(w, h);
    const { data, frames, bins } = spec;
    for (let x = 0; x < w; x++) {
      const f0 = Math.floor((x / w) * frames);
      const f1 = Math.max(f0 + 1, Math.floor(((x + 1) / w) * frames));
      for (let y = 0; y < h; y++) {
        const b = Math.min(bins - 1, Math.floor((1 - (y + 0.5) / h) * bins));
        let v = 0;
        for (let f = f0; f < f1 && f < frames; f++) v = Math.max(v, data[f * bins + b]);
        const o = (y * w + x) * 4;
        img.data[o] = LUT[v * 3];
        img.data[o + 1] = LUT[v * 3 + 1];
        img.data[o + 2] = LUT[v * 3 + 2];
        img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  });

  function timeAt(clientX: number): number {
    if (!box) return 0;
    const r = box.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((clientX - r.left) / r.width) * duration));
  }
  function onpointerdown(e: PointerEvent) {
    if (e.button !== 0) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag = { x0: e.clientX, t0: timeAt(e.clientX), moved: false };
  }
  function onpointermove(e: PointerEvent) {
    if (!drag || !selectable) return;
    if (Math.abs(e.clientX - drag.x0) < 3 && !drag.moved) return;
    drag.moved = true;
    const t = timeAt(e.clientX);
    onSelect?.({ start: Math.min(drag.t0, t), end: Math.max(drag.t0, t) });
  }
  function onpointerup(e: PointerEvent) {
    if (drag && !drag.moved) onSeek?.(timeAt(e.clientX));
    drag = null;
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    onSeek?.(Math.min(duration, Math.max(0, (position ?? 0) + (e.key === 'ArrowRight' ? 1 : -1))));
  }
</script>

<div
  class="spec"
  bind:this={box}
  style:height={`${height}px`}
  role="slider"
  tabindex="0"
  aria-label={`Spectrogram, ${duration.toFixed(1)} s of audio`}
  aria-valuemin={0}
  aria-valuemax={Math.round(duration * 10) / 10}
  aria-valuenow={Math.round((position ?? 0) * 10) / 10}
  {onpointerdown}
  {onpointermove}
  {onpointerup}
  {onkeydown}
>
  <canvas bind:this={canvas} data-view="spectrum" style:height={`${height}px`}></canvas>
  {#each ticks as t (t.f)}
    <span class="tick mono" style:top={`${t.y * 100}%`}>{t.label}</span>
  {/each}
  {#if selection && duration > 0}
    <span class="sel" style:left={`${(selection.start / duration) * 100}%`} style:width={`${((selection.end - selection.start) / duration) * 100}%`}></span>
  {/if}
  {#if position != null && duration > 0}
    <span class="head" style:left={`${(position / duration) * 100}%`}></span>
  {/if}
</div>

<style>
  .spec {
    position: relative;
    width: 100%;
    background: #0a0a0a;
    border-radius: var(--r-xs);
    overflow: hidden;
    cursor: pointer;
    touch-action: none;
  }
  canvas {
    display: block;
    width: 100%;
  }
  .tick {
    position: absolute;
    left: 4px;
    transform: translateY(-50%);
    font-size: 10px;
    color: #f5f3ee;
    opacity: 0.75;
    pointer-events: none;
  }
  .sel {
    position: absolute;
    top: 0;
    bottom: 0;
    background: #f5f3ee22;
    border-left: 1px solid #f5f3eecc;
    border-right: 1px solid #f5f3eecc;
    pointer-events: none;
  }
  .head {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    background: #f5f3ee;
    pointer-events: none;
  }
</style>
