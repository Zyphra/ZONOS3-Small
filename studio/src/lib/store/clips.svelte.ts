/**
 * The shelf: reactive clip metadata (newest first) over the IndexedDB store, plus the audio a clip sends to the
 * server (`clipAudio`, the upload rule).
 */
import { ApiError } from '../api/client';
import { decodeBlob, forgetDecoded, primeDecoded } from '../audio/decode';
import type { Pcm } from '../audio/mix';
import { peaks } from '../audio/peaks';
import { toRate } from '../audio/resample';
import { wavBlob, wavSize } from '../audio/wav';
import { toast } from '../toasts.svelte';
import * as db from './db';
import type { ClipKind, ClipMeta, Note, NoteKind, Provenance, Region } from './types';

export const clips = $state<{ list: ClipMeta[]; loaded: boolean }>({ list: [], loaded: false });

/** Soft-deleted clips, kept in memory until their Undo window closes. */
const trash = new Map<string, { meta: ClipMeta; timer: number }>();
let persistAsked = false;

export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const KIND_LABEL: Record<ClipKind, string> = {
  recording: 'Recording',
  upload: 'Upload',
  speech: 'Speech',
  sound: 'Sound',
  continuation: 'Continuation',
  stitch: 'Stitch',
  dialogue: 'Dialogue',
  turn: 'Turn',
};

/** The first 40 chars of `text` (tags removed), else `"<Kind> <HH:MM>"`. */
export function defaultClipName(kind: ClipKind, text?: string, at = new Date()): string {
  const clean = (text ?? '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (clean) return clean.length > 40 ? `${clean.slice(0, 40).trimEnd()}…` : clean;
  const hh = String(at.getHours()).padStart(2, '0');
  const mm = String(at.getMinutes()).padStart(2, '0');
  return `${KIND_LABEL[kind]} ${hh}:${mm}`;
}

export async function loadClips(): Promise<void> {
  clips.list = (await db.listClips()).filter((c) => !trash.has(c.id));
  clips.loaded = true;
}

export interface NewClip {
  kind: ClipKind;
  /** Defaults to the request's `input` or `prompt` (see defaultClipName). */
  name?: string;
  blob: Blob;
  /** Defaults to `blob.type`. */
  mime?: string;
  /** The decoded audio when it is in hand; otherwise the blob is decoded. */
  pcm?: Float32Array;
  sr?: number;
  provenance: Provenance;
  sources?: string[];
  speakerNames?: Record<number, string>;
}

/** Stores a new clip and prepends it to the shelf. */
export async function createClip(c: NewClip): Promise<ClipMeta> {
  const id = newId();
  let audio: Pcm;
  if (c.pcm && c.sr) {
    audio = { pcm: c.pcm, sr: c.sr };
    primeDecoded(id, audio);
  } else audio = await decodeBlob(c.blob, id);
  const params = c.provenance.params;
  const text = typeof params.input === 'string' ? params.input : typeof params.prompt === 'string' ? params.prompt : undefined;
  const meta: ClipMeta = {
    id,
    name: c.name?.trim() || defaultClipName(c.kind, text),
    kind: c.kind,
    created: Date.now(),
    duration: audio.pcm.length / audio.sr,
    sampleRate: audio.sr,
    mime: c.mime ?? (c.blob.type || 'audio/wav'),
    peaks: peaks(audio.pcm, 200),
    provenance: c.provenance,
    sources: c.sources ?? [],
    notes: [],
    speakerNames: c.speakerNames ?? {},
  };
  await db.putClip(meta, c.blob);
  clips.list.unshift(meta);
  if (!persistAsked) {
    persistAsked = true;
    void navigator.storage?.persist?.().catch(() => false);
  }
  return meta;
}

/** The shelf's (reactive) metadata of a clip, if it is on the shelf. */
export function getClipMeta(id: string): ClipMeta | undefined {
  return clips.list.find((c) => c.id === id);
}

async function metaOf(id: string): Promise<ClipMeta | undefined> {
  return getClipMeta(id) ?? trash.get(id)?.meta ?? (await db.getClip(id));
}

export async function updateClip(id: string, patch: Partial<Omit<ClipMeta, 'id'>>): Promise<void> {
  const live = getClipMeta(id);
  if (!live) {
    await db.updateClip(id, patch);
    return;
  }
  Object.assign(live, patch);
  await db.putClipMeta($state.snapshot(live) as ClipMeta);
}

/** Adds a note to a clip and resolves to it. */
export async function addNote(clipId: string, note: { kind: NoteKind; text: string; params: Record<string, unknown>; question?: string }): Promise<Note> {
  const full: Note = { id: newId(), created: Date.now(), ...note };
  const live = getClipMeta(clipId);
  if (live) {
    live.notes.push(full);
    await db.putClipMeta($state.snapshot(live) as ClipMeta);
  } else {
    const meta = await db.getClip(clipId);
    if (!meta) throw new Error('That clip no longer exists');
    await db.putClipMeta({ ...meta, notes: [...meta.notes, full] });
  }
  return full;
}

export function rename(id: string, name: string): Promise<void> {
  return updateClip(id, { name: name.trim() || defaultClipName(getClipMeta(id)?.kind ?? 'upload') });
}

export function newestNote(meta: ClipMeta, kind: NoteKind): Note | undefined {
  let best: Note | undefined;
  for (const n of meta.notes) if (n.kind === kind && (!best || n.created >= best.created)) best = n;
  return best;
}

/** Removes clips from the shelf with an 8 s Undo toast; they leave IndexedDB when it closes. */
export function softDelete(ids: string | string[]): void {
  const list = (Array.isArray(ids) ? ids : [ids]).map(getClipMeta).filter((m): m is ClipMeta => !!m);
  if (!list.length) return;
  for (const meta of list) {
    clips.list.splice(clips.list.indexOf(meta), 1);
    const timer = setTimeout(() => {
      trash.delete(meta.id);
      forgetDecoded(meta.id);
      void db.deleteClip(meta.id);
    }, 8000);
    trash.set(meta.id, { meta, timer });
  }
  const text = list.length === 1 ? `Deleted “${list[0].name}”` : `Deleted ${list.length} clips`;
  toast(text, { action: { label: 'Undo', run: () => list.forEach((m) => restore(m.id)) }, timeoutMs: 8000 });
}

/** Puts a soft-deleted clip back on the shelf. */
export function restore(id: string): void {
  const t = trash.get(id);
  if (!t) return;
  clearTimeout(t.timer);
  trash.delete(id);
  const i = clips.list.findIndex((c) => c.created < t.meta.created);
  clips.list.splice(i < 0 ? clips.list.length : i, 0, t.meta);
}

/** Deletes every clip and doc from this device. */
export async function clearClips(): Promise<void> {
  for (const [id, t] of trash) {
    clearTimeout(t.timer);
    forgetDecoded(id);
  }
  trash.clear();
  for (const c of clips.list) forgetDecoded(c.id);
  await db.clearLibrary();
  clips.list = [];
}

/** A clip's mono PCM at its own rate (cached for the 20 latest clips). */
export async function clipPcm(id: string): Promise<Pcm> {
  const blob = await db.getAudio(id);
  if (!blob) throw new Error('This clip’s audio is missing');
  return decodeBlob(blob, id);
}

const MAX_UPLOAD = 24 * 1024 * 1024;
export const TOO_LONG = 'This clip is too long for one request (about 13 minutes at most). Trim it first.';

/**
 * The audio a clip sends to the server, of `region` (default: the whole clip).
 * - `reference` (voices, continuation sources, history): a WAV at 44.1 kHz, or the source rate when lower.
 * - `analysis` (transcribe, translate, chat, caption): a 16 kHz WAV. Past 24 MiB it falls back to the original
 *   upload when that is ≤ 24 MiB and neither webm nor mp4 (whole clip only); else it throws ApiError(400, TOO_LONG).
 */
export async function clipAudio(id: string, purpose: 'analysis' | 'reference', region?: Region): Promise<Blob> {
  const meta = await metaOf(id);
  const { pcm, sr } = await clipPcm(id);
  const a = region ? Math.max(0, Math.min(pcm.length, Math.round(region.start * sr))) : 0;
  const b = region ? Math.max(a, Math.min(pcm.length, Math.round(region.end * sr))) : pcm.length;
  const part = pcm.subarray(a, b);
  const whole = a === 0 && b === pcm.length;
  if (purpose === 'reference') {
    const rate = Math.min(44100, sr);
    return wavBlob(await toRate(part, sr, rate), rate);
  }
  if (wavSize(Math.round((part.length * 16000) / sr)) > MAX_UPLOAD) {
    const original = whole ? await db.getAudio(id) : undefined;
    const mime = meta?.mime ?? original?.type ?? '';
    if (original && original.size <= MAX_UPLOAD && !/webm|mp4/.test(mime)) return original;
    throw new ApiError(400, TOO_LONG, { code: 'clip_too_long' });
  }
  if (whole && sr === 16000 && meta?.mime === 'audio/wav') {
    const stored = await db.getAudio(id);
    if (stored) return stored;
  }
  return wavBlob(await toRate(part, sr, 16000), 16000);
}
