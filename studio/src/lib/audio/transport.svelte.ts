/**
 * The global player: one audible source at a time, a shelf clip or a live stream. Starting anything stops what was
 * playing. `now` drives the transport bar; its position follows requestAnimationFrame.
 */
import { clipPcm, getClipMeta } from '../store/clips.svelte';
import { StreamPlayer } from './stream-player';

export const now = $state({
  clipId: null as string | null,
  label: '',
  /** A live stream is still receiving audio. */
  streaming: false,
  /** Seconds. */
  position: 0,
  duration: 0,
  playing: false,
});

export interface StopEvent {
  /** 'ended': played to the end; 'stopped': stopped, or replaced by other playback. */
  reason: 'ended' | 'stopped';
  /** The playback that stopped: a LiveHandle's `id`, or the id returned by playClip. */
  source: number;
  clipId: string | null;
}

export interface LiveHandle {
  readonly id: number;
  /** Appends PCM at 44.1 kHz; plays it unless paused. Ignored once this stream is no longer current. */
  push(pcm: Float32Array): void;
  /** The stream is complete: plays out what is queued, then stops with reason 'ended'. */
  end(): void;
  /** Stops this stream if it is still the current playback. */
  stop(): void;
  /** Names the clip the stream became (enables Open and Download on the transport). */
  setClipId(id: string): void;
}

const LIVE_RATE = 44100;

/** The current source: what plays now, and what pause/resume/seek act on. */
interface Source {
  id: number;
  /** Audio received so far (live) or the whole clip; `length` samples are valid. */
  pcm: Float32Array;
  length: number;
  sr: number;
  /** Live input finished (always true for clips). */
  complete: boolean;
}

let cur: Source | null = null;
let player: StreamPlayer | null = null;
/** Seconds of the source before the player's first sample (a seek or a resume). */
let offset = 0;
let nextSource = 1;
let raf = 0;
const listeners = new Set<(e: StopEvent) => void>();

/** Listens for playback stopping (ended, stopped or replaced); returns the unsubscribe. */
export function onStop(listener: (e: StopEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(reason: StopEvent['reason'], source: Source) {
  const e: StopEvent = { reason, source: source.id, clipId: now.clipId };
  for (const l of [...listeners]) l(e);
}

function tick() {
  raf = 0;
  if (!cur || !player || !now.playing) return;
  const p = player.position();
  if (p !== null) now.position = Math.min(offset + p, cur.length / cur.sr);
  now.duration = cur.length / cur.sr;
  raf = requestAnimationFrame(tick);
}

function startTicking() {
  if (!raf) raf = requestAnimationFrame(tick);
}

function killPlayer() {
  if (!player) return;
  player.onEnded = null;
  player.stop();
  player = null;
}

/** Starts the player on `src` from `from` seconds. */
function playFrom(src: Source, from: number) {
  killPlayer();
  const skip = Math.max(0, Math.min(src.length, Math.round(from * src.sr)));
  const p = new StreamPlayer(src.sr);
  player = p;
  offset = skip / src.sr;
  p.onEnded = () => {
    if (player !== p || cur !== src) return;
    player = null;
    now.playing = false;
    now.position = 0;
    emit('ended', src);
  };
  now.position = offset;
  now.playing = true;
  startTicking();
  void p.begin();
  if (skip < src.length) p.push(src.pcm.subarray(skip, src.length));
  p.flush();
  if (src.complete) p.end();
}

/** Stops the current source (if any) and fires 'stopped'. */
function replace() {
  const old = cur;
  killPlayer();
  cur = null;
  now.playing = false;
  now.streaming = false;
  if (old) emit('stopped', old);
}

/** Plays a shelf clip from `from` seconds; resolves to its source id (see StopEvent). */
export async function playClip(id: string, from = 0): Promise<number> {
  replace();
  const sourceId = nextSource++;
  now.clipId = id;
  now.label = getClipMeta(id)?.name ?? '';
  now.position = from;
  const { pcm, sr } = await clipPcm(id);
  // Another playback started while decoding.
  if (nextSource !== sourceId + 1) return sourceId;
  cur = { id: sourceId, pcm, length: pcm.length, sr, complete: true };
  now.duration = pcm.length / sr;
  playFrom(cur, from);
  return sourceId;
}

/** Starts a live stream (TTS as it arrives). */
export function streamStart(label: string, opts: { clipId?: string } = {}): LiveHandle {
  replace();
  const src: Source = { id: nextSource++, pcm: new Float32Array(LIVE_RATE * 4), length: 0, sr: LIVE_RATE, complete: false };
  cur = src;
  now.clipId = opts.clipId ?? null;
  now.label = label;
  now.duration = 0;
  now.streaming = true;
  playFrom(src, 0);
  const current = () => cur === src;
  return {
    id: src.id,
    push(pcm) {
      if (!current() || src.complete) return;
      if (src.length + pcm.length > src.pcm.length) {
        let cap = src.pcm.length;
        while (cap < src.length + pcm.length) cap *= 2;
        const grown = new Float32Array(cap);
        grown.set(src.pcm.subarray(0, src.length));
        src.pcm = grown;
      }
      src.pcm.set(pcm, src.length);
      src.length += pcm.length;
      if (now.playing) player?.push(pcm);
    },
    end() {
      if (!current() || src.complete) return;
      src.complete = true;
      now.streaming = false;
      now.duration = src.length / src.sr;
      if (now.playing) player?.end();
    },
    stop() {
      if (current()) stop();
    },
    setClipId(id) {
      if (current()) now.clipId = id;
    },
  };
}

/** Pauses; `resume()` continues from the same point (a live stream keeps receiving meanwhile). */
export function pause(): void {
  if (!cur || !now.playing) return;
  const p = player?.position();
  if (p !== null && p !== undefined) now.position = offset + p;
  killPlayer();
  now.playing = false;
}

export function resume(): void {
  if (!cur) {
    if (now.clipId) void playClip(now.clipId, now.position);
    return;
  }
  if (now.playing) return;
  const at = now.position >= cur.length / cur.sr - 0.01 ? 0 : now.position;
  playFrom(cur, at);
}

/** Space: pause when playing, else resume. */
export function toggle(): void {
  if (now.playing) pause();
  else resume();
}

/** Stops playback (Esc). The transport keeps the clip, rewound to 0. */
export function stop(): void {
  // Cancels a clip still decoding in playClip.
  nextSource++;
  if (!cur) return;
  const old = cur;
  killPlayer();
  // A stopped live stream can't receive more audio, but what arrived can be replayed.
  old.complete = true;
  now.playing = false;
  now.streaming = false;
  now.position = 0;
  emit('stopped', old);
}

export function seek(t: number): void {
  if (!cur) {
    now.position = Math.max(0, t);
    return;
  }
  const at = Math.max(0, Math.min(t, cur.length / cur.sr));
  if (now.playing) playFrom(cur, at);
  else now.position = at;
}
