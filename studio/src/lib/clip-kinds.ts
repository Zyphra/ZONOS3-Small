/** How each clip kind is shown everywhere: its icon, its modality hue (a CSS color) and its name. */
import { AudioLines, AudioWaveform, Combine, FileMusic, MessageCircle, MessagesSquare, Mic, StepForward } from '@lucide/svelte';
import type { Component } from 'svelte';
import type { ClipKind } from './store/types';

export const KIND_ICON: Record<ClipKind, Component<{ size?: number; strokeWidth?: number }>> = {
  recording: Mic,
  upload: FileMusic,
  speech: AudioLines,
  sound: AudioWaveform,
  continuation: StepForward,
  stitch: Combine,
  dialogue: MessagesSquare,
  turn: MessageCircle,
};

export const KIND_HUE: Record<ClipKind, string> = {
  recording: 'var(--media)',
  upload: 'var(--media)',
  speech: 'var(--speech)',
  sound: 'var(--sound)',
  continuation: 'var(--sound)',
  stitch: 'var(--sound)',
  dialogue: 'var(--speech)',
  turn: 'var(--live)',
};

export const KIND_LABEL: Record<ClipKind, string> = {
  recording: 'Recording',
  upload: 'Upload',
  speech: 'Speech',
  sound: 'Sound',
  continuation: 'Continuation',
  stitch: 'Stitch',
  dialogue: 'Dialogue',
  turn: 'Turn',
};

/** A clip duration as shown on cards: "6.2 s" under a minute, else "4:12" (or "1:02:03"). */
export function formatDuration(s: number): string {
  if (s < 60) return `${s.toFixed(1)} s`;
  const t = Math.round(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
