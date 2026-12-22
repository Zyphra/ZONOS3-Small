<script lang="ts">
  import type { Region } from '../lib/store/types';

  /**
   * Canvas waveform (DPR-aware, min/max per pixel column) with playhead, click-to-seek and, when `selectable`,
   * drag-to-select a region. Keyboard: arrows seek ±1 s, or nudge the selection by 0.1 s (Shift: 1 s).
   */
  let {
    peaks,
    pcm,
    duration,
    hue = 'var(--text-2)',
    height = 48,
    position = null,
    onSeek,
    selectable = false,
    selection = null,
    onSelect,
    label,
  }: {
    /** Max-abs values in [0, 1] (ClipMeta.peaks). */
    peaks?: number[];
    pcm?: Float32Array;
    duration: number;
    /** Any CSS color, e.g. `var(--speech)`. */
    hue?: string;
    height?: number;
    position?: number | null;
    onSeek?: (t: number) => void;
    selectable?: boolean;
    selection?: Region | null;
    onSelect?: (r: Region | null) => void;
    label?: string;
  } = $props();

  let box = $state<HTMLDivElement>();
  let canvas = $state<HTMLCanvasElement>();
  let width = $state(0);
  let themeTick = $state(0);
  let drag: { x0: number; t0: number; moved: boolean } | null = null;

  const interactive = $derived(!!onSeek || selectable);
  const aria = $derived(label ?? `${duration.toFixed(1)} s of audio`);

  /** [min, max] per column in [-1, 1]. */
  function columns(n: number): Float32Array {
    const out = new Float32Array(n * 2);
    if (pcm && pcm.length) {
      const per = pcm.length / n;
      for (let c = 0; c < n; c++) {
        let lo = 0;
        let hi = 0;
        const a = Math.floor(c * per);
        const b = Math.max(a + 1, Math.floor((c + 1) * per));
        for (let i = a; i < b && i < pcm.length; i++) {
          const v = pcm[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        out[c * 2] = lo;
        out[c * 2 + 1] = hi;
      }
    } else if (peaks && peaks.length) {
      const per = peaks.length / n;
      for (let c = 0; c < n; c++) {
        let m = 0;
        const a = Math.floor(c * per);
        const b = Math.max(a + 1, Math.floor((c + 1) * per));
        for (let i = a; i < b && i < peaks.length; i++) m = Math.max(m, peaks[i]);
        out[c * 2] = -m;
        out[c * 2 + 1] = m;
      }
    }
    return out;
  }

  $effect(() => {
    if (!box) return;
    const ro = new ResizeObserver(() => (width = box?.clientWidth ?? 0));
    ro.observe(box);
    width = box.clientWidth;
    const mo = new MutationObserver(() => themeTick++);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  });

  $effect(() => {
    void themeTick;
    draw(width, peaks, pcm, position, selection, hue, height);
  });

  function draw(w: number, _p: unknown, _x: unknown, pos: number | null, sel: Region | null, _h: string, h: number) {
    if (!canvas || w <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const cs = getComputedStyle(canvas);
    const color = cs.color;
    const text = cs.getPropertyValue('--text').trim() || '#fff';
    const n = Math.max(1, Math.floor(w));
    const cols = columns(n);
    const mid = h / 2;
    const playedX = pos != null && duration > 0 ? (pos / duration) * w : -1;
    if (sel && duration > 0) {
      const x0 = (sel.start / duration) * w;
      const x1 = (sel.end / duration) * w;
      g.fillStyle = text;
      g.globalAlpha = 0.12;
      g.fillRect(x0, 0, x1 - x0, h);
      g.globalAlpha = 0.9;
      g.fillRect(x0, 0, 1, h);
      g.fillRect(x1 - 1, 0, 1, h);
    }
    g.fillStyle = color;
    for (let c = 0; c < n; c++) {
      const lo = cols[c * 2];
      const hi = cols[c * 2 + 1];
      const y0 = mid - Math.max(hi, 0.01) * mid;
      const y1 = mid - Math.min(lo, -0.01) * mid;
      g.globalAlpha = playedX >= 0 && c > playedX ? 0.45 : 1;
      g.fillRect(c, y0, 1, Math.max(1, y1 - y0));
    }
    g.globalAlpha = 1;
    if (playedX >= 0) {
      g.fillStyle = text;
      g.fillRect(Math.min(w - 2, playedX), 0, 2, h);
    }
  }

  function timeAt(clientX: number): number {
    if (!box) return 0;
    const r = box.getBoundingClientRect();
    return Math.min(duration, Math.max(0, ((clientX - r.left) / r.width) * duration));
  }

  function onpointerdown(e: PointerEvent) {
    if (!interactive || e.button !== 0) return;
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
    if (!drag) return;
    if (!drag.moved) onSeek?.(timeAt(e.clientX));
    drag = null;
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    if (selectable && selection) {
      const d = dir * (e.shiftKey ? 1 : 0.1);
      const len = selection.end - selection.start;
      const start = Math.min(Math.max(0, selection.start + d), Math.max(0, duration - len));
      onSelect?.({ start, end: start + len });
    } else onSeek?.(Math.min(duration, Math.max(0, (position ?? 0) + dir)));
  }
</script>

{#if interactive}
  <div
    class="wf"
    class:selectable
    bind:this={box}
    style:height={`${height}px`}
    role="slider"
    tabindex="0"
    aria-label={aria}
    aria-valuemin={0}
    aria-valuemax={Math.round(duration * 10) / 10}
    aria-valuenow={Math.round((position ?? 0) * 10) / 10}
    {onpointerdown}
    {onpointermove}
    {onpointerup}
    {onkeydown}
  >
    <canvas bind:this={canvas} style:color={hue} style:height={`${height}px`}></canvas>
  </div>
{:else}
  <div class="wf" bind:this={box} style:height={`${height}px`} role="img" aria-label={aria}>
    <canvas bind:this={canvas} style:color={hue} style:height={`${height}px`}></canvas>
  </div>
{/if}

<style>
  .wf {
    position: relative;
    width: 100%;
    min-width: 0;
    touch-action: none;
  }
  .wf[role='slider'] {
    cursor: pointer;
  }
  .wf.selectable {
    cursor: crosshair;
  }
  canvas {
    display: block;
    width: 100%;
  }
</style>
