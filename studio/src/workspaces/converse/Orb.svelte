<script lang="ts">
  import { getAnalyser, getContext } from '../../lib/audio/context';
  import { STATE_LABEL, type AssistantState } from '../../lib/flows/assistant.svelte';

  /**
   * The Converse Orb: a canvas whose radius follows the mic level (listening, hearing) or the output level (speaking).
   * Listening/hearing in --listen, thinking in --text-3 pulsing every 1.2 s, speaking in --speech, interrupted a
   * --warn flash. Under reduced motion it draws one still frame per state.
   */
  let { phase, stream }: { phase: AssistantState; stream: MediaStream | null } = $props();

  let canvas = $state<HTMLCanvasElement>();
  let size = $state(240);

  const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  let still = $state(reduced?.matches ?? false);
  $effect(() => {
    if (!reduced) return;
    const f = (e: MediaQueryListEvent) => (still = e.matches);
    reduced.addEventListener('change', f);
    return () => reduced.removeEventListener('change', f);
  });

  /** The mic's analyser while the stream is open. */
  let micAnalyser: AnalyserNode | null = null;
  $effect(() => {
    if (!stream) return;
    const ctx = getContext();
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    const src = ctx.createMediaStreamSource(stream);
    src.connect(an);
    micAnalyser = an;
    return () => {
      src.disconnect();
      an.disconnect();
      if (micAnalyser === an) micAnalyser = null;
    };
  });

  const buf = new Float32Array(1024);
  function level(an: AnalyserNode | null): number {
    if (!an) return 0;
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return Math.min(1, Math.sqrt(sum / buf.length) * 5);
  }

  const HUE: Record<AssistantState, string> = {
    off: '--text-3',
    listening: '--listen',
    hearing: '--listen',
    thinking: '--text-3',
    speaking: '--speech',
    interrupted: '--warn',
  };

  /** Bumped on a theme switch: the colors come from the new tokens. */
  let theme = $state(0);
  $effect(() => {
    const c = canvas;
    if (!c) return;
    const ro = new ResizeObserver(() => (size = c.clientWidth || 240));
    ro.observe(c);
    const mo = new MutationObserver(() => theme++);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  });

  $effect(() => {
    const c = canvas;
    const s = phase;
    const px = size;
    const isStill = still;
    void theme;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(px * dpr);
    c.height = Math.round(px * dpr);
    const g = c.getContext('2d');
    if (!g) return;
    const color = getComputedStyle(c).getPropertyValue(HUE[s]).trim() || '#888';
    let smooth = 0;
    let raf = 0;
    const started = performance.now();
    const draw = (now: number) => {
      const t = now - started;
      const lv = isStill ? 0 : s === 'speaking' ? level(getAnalyser()) : s === 'listening' || s === 'hearing' ? level(micAnalyser) : 0;
      smooth += (lv - smooth) * 0.25;
      const r = (px * dpr) / 2;
      g.clearRect(0, 0, c.width, c.height);
      let alpha = 1;
      if (s === 'thinking' && !isStill) alpha = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin((t / 1200) * Math.PI * 2));
      if (s === 'interrupted' && !isStill) alpha = Math.max(0.35, 1 - t / 600);
      if (s === 'off') alpha = 0.5;
      g.fillStyle = color;
      // Halo: grows with the level.
      g.globalAlpha = 0.14 * alpha;
      g.beginPath();
      g.arc(r, r, r * (0.84 + 0.16 * smooth), 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 0.24 * alpha;
      g.beginPath();
      g.arc(r, r, r * (0.7 + 0.18 * smooth), 0, Math.PI * 2);
      g.fill();
      // Core.
      g.globalAlpha = 0.9 * alpha;
      g.beginPath();
      g.arc(r, r, r * (0.56 + 0.08 * smooth), 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
      if (!isStill) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  });
</script>

<div class="orb" role="img" aria-label={`Assistant: ${STATE_LABEL[phase]}`}>
  <canvas bind:this={canvas} aria-hidden="true"></canvas>
</div>

<style>
  .orb {
    display: block;
    width: 240px;
    height: 240px;
  }
  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
  @media (max-width: 759px) {
    .orb {
      width: 60vw;
      height: 60vw;
    }
  }
</style>
