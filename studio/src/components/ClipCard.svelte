<script lang="ts" module>
  import type { ClipMeta } from '../lib/store/types';

  /** Card height in px (fixed, so the shelf can window long lists). */
  export const CARD_H = 110;
  /** Below 760 px (36 px touch buttons). */
  export const CARD_H_PHONE = 124;

  /** "just now", "5 min ago", "3 h ago", "yesterday", "4 d ago", else a short date. */
  export function relTime(t: number, now: number): string {
    const s = Math.max(0, (now - t) / 1000);
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.max(1, Math.floor(s / 60))} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 2 * 86400) return 'yesterday';
    if (s < 7 * 86400) return `${Math.floor(s / 86400)} d ago`;
    return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  /** Shelf search: the name, transcript notes and the request's script or prompt, case-insensitive. */
  export function clipMatches(c: ClipMeta, query: string): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    if (c.name.toLowerCase().includes(q)) return true;
    if (c.notes.some((n) => n.kind === 'transcript' && n.text.toLowerCase().includes(q))) return true;
    const { input, prompt } = c.provenance.params;
    return [input, prompt].some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
  }
</script>

<script lang="ts">
  import { Check, Ellipsis, Pause, Play } from '@lucide/svelte';
  import { go } from '../app/nav';
  import * as transport from '../lib/audio/transport.svelte';
  import { formatDuration, KIND_HUE, KIND_ICON, KIND_LABEL } from '../lib/clip-kinds';
  import { reportError } from '../lib/errors';
  import { dragMaterial, focused } from '../lib/material.svelte';
  import { rename } from '../lib/store/clips.svelte';
  import ClipMenu from './ClipMenu.svelte';
  import Waveform from './Waveform.svelte';

  /**
   * A shelf clip: kind icon, name (double-click or F2 renames), duration, age, peaks with the playhead, play and the
   * ⋯ menu. Draggable as clip material; focusing it makes it the palette's material. Click selects (Shift: range,
   * Ctrl/⌘: toggle), Enter opens the clip, a long press (touch) or right-click opens the menu.
   */
  let {
    clip,
    selected = false,
    now = Date.now(),
    onselect,
  }: {
    clip: ClipMeta;
    selected?: boolean;
    /** Clock for the relative time (the shelf ticks it). */
    now?: number;
    onselect?: (mode: 'single' | 'toggle' | 'range') => void;
  } = $props();

  let menuOpen = $state(false);
  let menuBtn = $state<HTMLButtonElement>();
  let editing = $state(false);
  let draft = $state('');
  let press: { x: number; y: number; timer: number } | null = null;
  let suppressClick = false;

  const Icon = $derived(KIND_ICON[clip.kind]);
  const current = $derived(transport.now.clipId === clip.id);
  const playing = $derived(current && transport.now.playing);

  function togglePlay() {
    if (playing) transport.pause();
    else if (current) transport.resume();
    else transport.playClip(clip.id).catch((e) => reportError(e));
  }

  function startRename() {
    draft = clip.name;
    editing = true;
  }

  function commitRename() {
    if (!editing) return;
    editing = false;
    const name = draft.trim();
    if (name && name !== clip.name) rename(clip.id, name).catch((e) => reportError(e));
  }

  function fromControl(e: Event): boolean {
    const t = e.target as HTMLElement;
    return !!t.closest('button, input, [role="slider"]');
  }

  function onclick(e: MouseEvent) {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (fromControl(e)) return;
    onselect?.(e.shiftKey ? 'range' : e.metaKey || e.ctrlKey ? 'toggle' : 'single');
  }

  function ondblclick(e: MouseEvent) {
    if ((e.target as HTMLElement).closest('.name')) startRename();
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      go(`/clip/${clip.id}`);
    } else if (e.key === ' ') {
      e.preventDefault();
      onselect?.(e.shiftKey ? 'range' : 'toggle');
    } else if (e.key === 'F2') {
      e.preventDefault();
      startRename();
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      menuOpen = true;
    }
  }

  function clearPress() {
    if (press) clearTimeout(press.timer);
    press = null;
  }

  function onpointerdown(e: PointerEvent) {
    if (e.pointerType !== 'touch' || fromControl(e)) return;
    clearPress();
    press = {
      x: e.clientX,
      y: e.clientY,
      timer: window.setTimeout(() => {
        press = null;
        suppressClick = true;
        menuOpen = true;
      }, 500),
    };
  }

  function onpointermove(e: PointerEvent) {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) clearPress();
  }

  function oncontextmenu(e: MouseEvent) {
    if (editing) return;
    e.preventDefault();
    clearPress();
    menuOpen = true;
  }

  function onfocusin() {
    focused.material = { kind: 'clip', clipId: clip.id };
    focused.label = clip.name;
  }

  function autofocus(node: HTMLInputElement) {
    node.focus();
    node.select();
  }
</script>

<div
  class="card"
  class:selected
  role="option"
  aria-selected={selected}
  aria-label={`${clip.name}, ${KIND_LABEL[clip.kind]}, ${formatDuration(clip.duration)}`}
  tabindex="0"
  data-clip-id={clip.id}
  draggable={!editing}
  style:--hue={KIND_HUE[clip.kind]}
  ondragstart={(e) => dragMaterial(e, { kind: 'clip', clipId: clip.id })}
  {onfocusin}
  {onclick}
  {ondblclick}
  {onkeydown}
  {onpointerdown}
  {onpointermove}
  onpointerup={clearPress}
  onpointercancel={clearPress}
  {oncontextmenu}
>
  <div class="top">
    <span class="kind" title={KIND_LABEL[clip.kind]}><Icon size={18} strokeWidth={1.75} /></span>
    {#if editing}
      <input
        class="input name-input"
        aria-label="Clip name"
        bind:value={draft}
        use:autofocus
        onblur={commitRename}
        onkeydown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') commitRename();
          if (e.key === 'Escape') editing = false;
        }}
      />
    {:else}
      {#if selected}<span class="check" aria-hidden="true"><Check size={14} strokeWidth={2} /></span>{/if}
      <span class="name" title={`${clip.name} (double-click to rename)`}>{clip.name}</span>
    {/if}
    <button
      type="button"
      class="icon-btn sm"
      aria-label={`Actions for ${clip.name}`}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      bind:this={menuBtn}
      onclick={() => (menuOpen = !menuOpen)}><Ellipsis size={18} strokeWidth={1.75} /></button
    >
  </div>
  <div class="meta small muted">
    {KIND_LABEL[clip.kind]} · <span class="mono">{formatDuration(clip.duration)}</span> · {relTime(clip.created, now)}
  </div>
  <div class="wave-row">
    <button type="button" class="icon-btn sm play" aria-label={playing ? `Pause ${clip.name}` : `Play ${clip.name}`} onclick={togglePlay}>
      {#if playing}<Pause size={16} strokeWidth={1.75} />{:else}<Play size={16} strokeWidth={1.75} />{/if}
    </button>
    <Waveform
      peaks={clip.peaks}
      duration={clip.duration}
      hue={KIND_HUE[clip.kind]}
      height={32}
      position={current ? transport.now.position : null}
      onSeek={current ? (t) => transport.seek(t) : (t) => transport.playClip(clip.id, t).catch((e) => reportError(e))}
    />
  </div>
</div>

<ClipMenu clipId={clip.id} anchor={menuBtn} bind:open={menuOpen} />

<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: 2px;
    height: 110px;
    padding: 10px var(--s3);
    border-radius: var(--r-md);
    border: 1px solid var(--line);
    background: var(--surface);
    box-shadow: var(--shadow-1);
    cursor: default;
    user-select: none;
    -webkit-touch-callout: none;
  }
  .card:hover {
    border-color: var(--line-strong);
  }
  .card.selected {
    background: var(--surface-2);
    border-color: var(--text-3);
  }
  .top {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--s2);
    height: 28px;
  }
  .kind {
    display: inline-flex;
    color: var(--hue);
    flex: none;
  }
  .check {
    display: inline-flex;
    color: var(--text);
    flex: none;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .name-input {
    flex: 1;
    min-height: 28px;
    height: 28px;
  }
  .meta {
    flex: none;
    line-height: 18px;
    padding-left: 26px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .wave-row {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin-top: 4px;
  }
  .play {
    flex: none;
    border-color: var(--line-strong);
  }
  /* Phone: 36 px buttons need a taller card (CARD_H_PHONE). */
  @media (max-width: 759px) {
    .card {
      height: 124px;
    }
    .top {
      height: 36px;
    }
  }
</style>
