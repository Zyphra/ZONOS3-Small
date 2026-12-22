import { blobToDataUrl } from '../audio/files';
import { clipAudio, getClipMeta, newestNote } from '../store/clips.svelte';
import { ROSTER } from '../voices.svelte';

/** A voice choice: no reference, a voice registered on the server, or (a region of) a shelf clip. */
export type VoiceRef = { kind: 'default' } | { kind: 'registered'; name: string } | { kind: 'clip'; clipId: string; start?: number; end?: number };

export type SpeechReference = { voice: string } | { audio: string; text?: string };

export interface VoiceFields {
  voice?: string;
  ref_audio?: string;
  ref_text?: string;
  references?: SpeechReference[];
}

/** Seconds of a clip sent as a voice reference when no region is chosen. */
export const CLIP_REF_SECONDS = 30;

const SPEAKER_TAG = /\[(?:backchannel:)?speaker[: ]\d{1,2}\]/g;

async function clipReference(ref: Extract<VoiceRef, { kind: 'clip' }>): Promise<{ audio: string; text?: string }> {
  const meta = getClipMeta(ref.clipId);
  const duration = meta?.duration ?? Infinity;
  const start = Math.max(0, ref.start ?? 0);
  const end = Math.min(duration, ref.end ?? start + CLIP_REF_SECONDS);
  const audio = await blobToDataUrl(await clipAudio(ref.clipId, 'reference', { start, end }));
  // A transcript describes the whole clip: it is only a faithful ref_text when the whole clip is sent.
  const whole = meta && start === 0 && end >= meta.duration - 0.05;
  const note = whole ? newestNote(meta, 'transcript') : undefined;
  const text = note?.text.replace(SPEAKER_TAG, ' ').replace(/\s+/g, ' ').trim();
  return text ? { audio, text } : { audio };
}

/**
 * Request fields for a list of voices: the first non-default ref becomes `voice` (registered) or `ref_audio` +
 * `ref_text` (clip); later ones become `references[]` in order. Default refs send nothing.
 */
export async function voiceFields(refs: VoiceRef[]): Promise<VoiceFields> {
  const real = refs.filter((r): r is Exclude<VoiceRef, { kind: 'default' }> => r.kind !== 'default');
  const resolved = await Promise.all(real.map((r) => (r.kind === 'registered' ? { voice: r.name } : clipReference(r))));
  const out: VoiceFields = {};
  const [first, ...rest] = resolved;
  if (!first) return out;
  if ('voice' in first) out.voice = first.voice;
  else {
    out.ref_audio = first.audio;
    if (first.text) out.ref_text = first.text;
  }
  if (rest.length) out.references = rest;
  return out;
}

/** A short name for a voice: the starter display name, the registered name, the clip name, or 'Default'. */
export function voiceLabel(ref: VoiceRef): string {
  if (ref.kind === 'default') return 'Default';
  if (ref.kind === 'registered') return ROSTER.find((v) => v.name === ref.name)?.display ?? ref.name;
  return getClipMeta(ref.clipId)?.name ?? 'Clip';
}
