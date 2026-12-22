/**
 * Clip-making flows: text to speech (chunked past 4096 chars) and continuation. No UI and no job: callers run them
 * through `runJob`. `record` is the instrument provenance written to `provenance.instrument`.
 */
import { continueAudio, streamAudio, type AudioResult, type Usage } from '../api/audio';
import { voiceFields, voiceLabel, type VoiceFields, type VoiceRef } from '../api/voice-ref';
import { sequence } from '../audio/mix';
import { wavBlob } from '../audio/wav';
import { splitSentences } from '../sentences';
import { clipAudio, clipPcm, createClip } from '../store/clips.svelte';
import { listDocs } from '../store/docs.svelte';
import type { ClipMeta, InstrumentRecord, Region } from '../store/types';
import { samplingFor, type Sampling, type VariationState } from '../variation';
import { defaultVoice } from '../voices.svelte';

export const MAX_INPUT = 4096;
/** Silence between the chunks of a long read. */
export const READ_GAP_S = 0.3;
/** Seconds of source a continuation request carries (the end of the source). */
export const CONTINUE_CONTEXT_S = 30;

export const randomSeed = (): number => Math.floor(Math.random() * 2 ** 31);

export interface SpeakOptions {
  voiceRefs: VoiceRef[];
  instructions?: string;
  pauses?: boolean;
  variation: VariationState;
  /** Raw slider values; they win over the variation preset (the "custom" state). */
  sampling?: Sampling;
  seed?: number;
  name?: string;
  sources?: string[];
  record?: InstrumentRecord;
}

/** Speak's current voice and instructions (its most recent doc), for the `speak` text instrument. */
export async function speakSettings(): Promise<{ voiceRefs: VoiceRef[]; instructions: string }> {
  const data = (await listDocs<{ voiceRefs?: VoiceRef[]; instructions?: string }>('speak'))[0]?.data;
  return {
    voiceRefs: data?.voiceRefs?.length ? data.voiceRefs : [defaultVoice('harper')],
    instructions: data?.instructions ?? '',
  };
}

/** The request body for provenance: audio fields replaced by `{clipId}` refs of the clip voices they came from. */
export function paramsWithRefs(body: Record<string, unknown>, fields: VoiceFields, refs: VoiceRef[]): Record<string, unknown> {
  const clipRefs = refs.filter((r) => r.kind !== 'default').map((r) => (r.kind === 'clip' ? { clipId: r.clipId, start: r.start, end: r.end } : null));
  const out: Record<string, unknown> = { ...body };
  if (fields.ref_audio) out.ref_audio = clipRefs[0] ?? null;
  if (fields.references) {
    out.references = fields.references.map((r, i) => ('audio' in r ? { audio: clipRefs[i + 1] ?? null, text: r.text } : r));
  }
  return out;
}

/**
 * Splits text for sequential TTS requests of at most `max` chars: whole paragraphs packed together, a paragraph over
 * `max` by its sentences, a sentence over `max` at the last space before the limit.
 */
export function splitForReading(text: string, max = MAX_INPUT): string[] {
  /** Pieces with the separator that joins each to the one before: a blank line between paragraphs, else a space. */
  const pieces: { text: string; sep: string }[] = [];
  for (const para of text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    const parts = para.length <= max ? [para] : splitSentences(para);
    parts.forEach((part, i) => {
      let s = part;
      let sep = i === 0 ? '\n\n' : ' ';
      while (s.length > max) {
        const cut = s.lastIndexOf(' ', max);
        const at = cut > 0 ? cut : max;
        pieces.push({ text: s.slice(0, at).trim(), sep });
        s = s.slice(at).trim();
        sep = ' ';
      }
      if (s) pieces.push({ text: s, sep });
    });
  }
  const out: string[] = [];
  for (const p of pieces) {
    const last = out.length - 1;
    if (last >= 0 && out[last].length + p.sep.length + p.text.length <= max) out[last] += p.sep + p.text;
    else out.push(p.text);
  }
  return out;
}

function speechBody(input: string, opts: SpeakOptions, fields: VoiceFields, seed: number): Record<string, unknown> {
  const body: Record<string, unknown> = { input, ...fields };
  if (opts.instructions?.trim()) body.instructions = opts.instructions.trim();
  if (opts.pauses) body.pauses = true;
  body.seed = seed;
  Object.assign(body, samplingFor(opts.variation, opts.sampling ?? {}));
  return body;
}

function addUsage(a: Usage | null, b: Usage | null): Usage | null {
  if (!a) return b;
  if (!b) return a;
  const out: Usage = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v;
  return out;
}

async function saveSpeech(text: string, opts: SpeakOptions, fields: VoiceFields, seed: number, res: AudioResult, chunks?: number): Promise<ClipMeta> {
  const params = paramsWithRefs(speechBody(text, opts, fields, seed), fields, opts.voiceRefs);
  params.response_format = 'pcm';
  params.sample_rate = res.sampleRate;
  if (chunks) params.chunks = chunks;
  return createClip({
    kind: 'speech',
    name: opts.name,
    blob: wavBlob(res.pcm, res.sampleRate),
    pcm: res.pcm,
    sr: res.sampleRate,
    provenance: {
      route: '/v1/audio/speech',
      params,
      seed,
      voice: voiceLabel(opts.voiceRefs[0] ?? { kind: 'default' }),
      ttfaMs: res.ttfaMs,
      finishReason: res.finishReason,
      usage: res.usage ?? undefined,
      instrument: opts.record,
    },
    sources: opts.sources,
  });
}

/**
 * Reads long text aloud: `splitForReading` chunks rendered in order (same voice, instructions and seed), joined with
 * 0.3 s gaps into one `speech` clip. `onChunk` hears the gaps too, so a live stream sounds like the clip.
 */
export async function readAloud(text: string, opts: SpeakOptions, onChunk?: (pcm: Float32Array) => void, signal?: AbortSignal): Promise<ClipMeta> {
  const fields = await voiceFields(opts.voiceRefs);
  const seed = opts.seed ?? randomSeed();
  const chunks = splitForReading(text);
  const parts: Float32Array[] = [];
  let first: AudioResult | null = null;
  let usage: Usage | null = null;
  let finishReason = 'stop';
  const t0 = performance.now();
  for (const [i, chunk] of chunks.entries()) {
    if (i > 0) onChunk?.(new Float32Array(Math.round(READ_GAP_S * 44100)));
    const res = await streamAudio('/v1/audio/speech', speechBody(chunk, opts, fields, seed), onChunk, signal);
    first ??= res;
    usage = addUsage(usage, res.usage);
    if (res.finishReason !== 'stop') finishReason = res.finishReason;
    parts.push(res.pcm);
  }
  const { pcm } = sequence(parts.map((p) => ({ pcm: p, sr: 44100 })), READ_GAP_S);
  const res: AudioResult = { pcm, sampleRate: 44100, finishReason, usage, ttfaMs: first?.ttfaMs ?? null, totalMs: performance.now() - t0 };
  return saveSpeech(text, opts, fields, seed, res, chunks.length);
}

/** Text to speech → a `speech` clip; text over 4096 chars goes through `readAloud`. */
export async function speakText(text: string, opts: SpeakOptions, onChunk?: (pcm: Float32Array) => void, signal?: AbortSignal): Promise<ClipMeta> {
  if (text.length > MAX_INPUT) return readAloud(text, opts, onChunk, signal);
  const fields = await voiceFields(opts.voiceRefs);
  const seed = opts.seed ?? randomSeed();
  const res = await streamAudio('/v1/audio/speech', speechBody(text, opts, fields, seed), onChunk, signal);
  return saveSpeech(text, opts, fields, seed, res);
}

export interface ContinueOptions {
  region?: Region;
  variation: VariationState;
  sampling?: Sampling;
  seed?: number;
  name?: string;
  record?: InstrumentRecord;
}

/** Continues a clip (or its region) by `seconds`: sends its last ≤30 s at 44.1 kHz → a `continuation` clip. */
export async function continueClip(clipId: string, seconds: number, opts: ContinueOptions, signal?: AbortSignal, onChunk?: (pcm: Float32Array) => void): Promise<ClipMeta> {
  const { pcm, sr } = await clipPcm(clipId);
  const duration = pcm.length / sr;
  const end = Math.min(duration, opts.region?.end ?? duration);
  const start = Math.max(opts.region?.start ?? 0, end - CONTINUE_CONTEXT_S);
  const file = await clipAudio(clipId, 'reference', { start, end });
  const seed = opts.seed ?? randomSeed();
  const sampling = samplingFor(opts.variation, opts.sampling ?? {});
  const res = await continueAudio(file, { max_seconds: seconds, seed, ...sampling }, onChunk, signal);
  return createClip({
    kind: 'continuation',
    name: opts.name,
    blob: wavBlob(res.pcm, res.sampleRate),
    pcm: res.pcm,
    sr: res.sampleRate,
    provenance: {
      route: '/v1/audio/continuations',
      params: { file: { clipId, start, end }, max_seconds: seconds, seed, ...sampling, response_format: 'pcm', sample_rate: res.sampleRate },
      seed,
      ttfaMs: res.ttfaMs,
      finishReason: res.finishReason,
      usage: res.usage ?? undefined,
      instrument: opts.record,
    },
    sources: [clipId],
  });
}
