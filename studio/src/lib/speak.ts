/**
 * Speak: the document, how a generation becomes takes (variations, director's notes, the delivery grid), the speech
 * request of a take, Best of N and Edit by sentence. `renderTake` is the one model call (callers run it as a job).
 */
import { streamAudio } from './api/audio';
import { voiceLabel, type VoiceFields, type VoiceRef } from './api/voice-ref';
import { wavBlob } from './audio/wav';
import { withNote } from './director';
import { paramsWithRefs, randomSeed } from './flows/speak';
import { gridCells, type Dim, type DimName } from './grid';
import { splitSentences } from './sentences';
import { createClip } from './store/clips.svelte';
import type { ClipMeta } from './store/types';
import { samplingFor, VARIATION_LABEL, WILDCARD, type Sampling, type VariationState } from './variation';

export { randomSeed };

export const MAX_SCRIPT = 4096;
export const TAKE_LABELS = ['A', 'B', 'C', 'D'] as const;
/** Takes a director's note makes: A and B with the parent's Variation, C Wildcard. */
export const NOTE_TAKES = 3;
/** Audio tokens per second (max length → max_new_tokens). */
export const TOKENS_PER_SECOND = 15;

export type SeedMode = 'random' | 'locked';

/** What a generation was made from (a snapshot of the doc's controls). */
export interface SpeakParams {
  script: string;
  voiceRefs: VoiceRef[];
  instructions: string;
  pauses: boolean;
  variation: VariationState;
  /** Raw slider values (they win over the preset). */
  sampling: Sampling;
  maxSeconds: number | null;
}

export interface TakeSlot {
  id: string;
  /** 'A'–'D', or the grid cell's value labels ("slow · calm"). */
  label: string;
  seed: number;
  /** The instructions this take was sent with (a note or a grid cell adds to the generation's). */
  instructions: string;
  /** The sampling fields sent. */
  sampling: Sampling;
  wildcard?: boolean;
  cell?: { col: number; row: number; labels: string[] };
  /** Null while rendering. */
  clipId: string | null;
}

export interface Generation {
  id: string;
  kind: 'takes' | 'grid';
  created: number;
  /** A director's note generation: the take (clip id) it was made from, and the note (chip label or free text). */
  parentTakeId?: string;
  note?: string;
  dims?: { a: DimName; b: DimName | null };
  params: SpeakParams;
  takes: TakeSlot[];
  /** The starred take (clip id). */
  keeperId: string | null;
  /** The keeper was picked by Best of N. */
  keptByBest?: boolean;
}

export interface SpeakDoc {
  script: string;
  voiceRefs: VoiceRef[];
  instructions: string;
  /** Name of the clip the instructions were matched from (the "from <clip>" chip). */
  instructionsFrom: string | null;
  pauses: boolean;
  variations: number;
  bestOfN: boolean;
  variation: VariationState;
  sampling: Sampling;
  seedMode: SeedMode;
  lockedSeed: number | null;
  maxSeconds: number | null;
  grid: { open: boolean; a: DimName; b: DimName | null };
  /** Newest first. */
  generations: Generation[];
}

export function newSpeakDoc(voiceRefs: VoiceRef[]): SpeakDoc {
  return {
    script: '',
    voiceRefs,
    instructions: '',
    instructionsFrom: null,
    pauses: false,
    variations: 1,
    bestOfN: false,
    variation: 'balanced',
    sampling: {},
    seedMode: 'random',
    lockedSeed: null,
    maxSeconds: null,
    grid: { open: false, a: 'Pace', b: null },
    generations: [],
  };
}

export const slotId = (): string => `t${Math.random().toString(36).slice(2, 10)}`;
const genId = (): string => `g${Math.random().toString(36).slice(2, 10)}`;

export function paramsOf(doc: SpeakDoc): SpeakParams {
  return {
    script: doc.script,
    voiceRefs: doc.voiceRefs.map((r) => ({ ...r })),
    instructions: doc.instructions.trim(),
    pauses: doc.pauses,
    variation: doc.variation,
    sampling: { ...doc.sampling },
    maxSeconds: doc.maxSeconds,
  };
}

/** The doc's seed for a new take: the locked seed, else a new random one. */
export function nextSeed(doc: Pick<SpeakDoc, 'seedMode' | 'lockedSeed'>): number {
  return doc.seedMode === 'locked' && doc.lockedSeed != null ? doc.lockedSeed : randomSeed();
}

function generation(kind: Generation['kind'], params: SpeakParams, takes: TakeSlot[], extra: Partial<Generation> = {}): Generation {
  return { id: genId(), kind, created: Date.now(), params, takes, keeperId: null, ...extra };
}

/** N takes (labels A–D) with the params' instructions and Variation; one seed per take. */
export function planTakes(params: SpeakParams, seeds: number[]): Generation {
  const sampling = samplingFor(params.variation, params.sampling);
  const takes = seeds.slice(0, TAKE_LABELS.length).map((seed, i) => ({
    id: slotId(),
    label: TAKE_LABELS[i],
    seed,
    instructions: params.instructions,
    sampling: { ...sampling },
    clipId: null,
  }));
  return generation('takes', params, takes);
}

/**
 * A director's note on a take: 3 takes with the take's instructions plus the note's sentence (so notes stack), new
 * seeds; A and B use the parent generation's Variation, C is Wildcard. Null when the instructions would exceed 4096.
 */
export function planNote(parent: Generation, take: TakeSlot, note: string, seeds: number[]): Generation | null {
  if (!take.clipId) return null;
  const instructions = withNote(take.instructions, note);
  if (instructions === null) return null;
  const base = samplingFor(parent.params.variation, parent.params.sampling);
  const params: SpeakParams = { ...parent.params, voiceRefs: parent.params.voiceRefs.map((r) => ({ ...r })), instructions };
  const takes = seeds.slice(0, NOTE_TAKES).map((seed, i) => {
    const wildcard = i === NOTE_TAKES - 1;
    return { id: slotId(), label: TAKE_LABELS[i], seed, instructions, sampling: wildcard ? { ...WILDCARD } : { ...base }, wildcard, clipId: null };
  });
  return generation('takes', params, takes, { parentTakeId: take.clipId, note });
}

/** The delivery grid: one take per cell (3 or 9), all on one seed so only the delivery differs. */
export function planGrid(params: SpeakParams, a: Dim, b: Dim | undefined, seed: number): Generation {
  const sampling = samplingFor(params.variation, params.sampling);
  const takes = gridCells(params.instructions, a, b).map((c) => ({
    id: slotId(),
    label: c.labels.filter(Boolean).join(' · '),
    seed,
    instructions: c.instructions,
    sampling: { ...sampling },
    cell: { col: c.col, row: c.row, labels: c.labels.filter((l): l is string => !!l) },
    clipId: null,
  }));
  return generation('grid', params, takes, { dims: { a: a.name, b: b?.name ?? null } });
}

/** The `/v1/audio/speech` body of a take (streamAudio adds pcm, 44.1 kHz and SSE). */
export function speechBody(params: SpeakParams, take: TakeSlot, fields: VoiceFields): Record<string, unknown> {
  const body: Record<string, unknown> = { input: params.script, ...fields };
  if (take.instructions) body.instructions = take.instructions;
  if (params.pauses) body.pauses = true;
  body.seed = take.seed;
  Object.assign(body, take.sampling);
  if (params.maxSeconds) body.max_new_tokens = Math.round(params.maxSeconds * TOKENS_PER_SECOND);
  return body;
}

/** Renders one take → a `speech` clip with full provenance. `onChunk` hears the audio as it arrives. */
export async function renderTake(
  params: SpeakParams,
  take: TakeSlot,
  fields: VoiceFields,
  onChunk?: (pcm: Float32Array) => void,
  signal?: AbortSignal,
): Promise<ClipMeta> {
  const body = speechBody(params, take, fields);
  const res = await streamAudio('/v1/audio/speech', body, onChunk, signal);
  const recorded = paramsWithRefs(body, fields, params.voiceRefs);
  Object.assign(recorded, { response_format: 'pcm', sample_rate: res.sampleRate, stream: true, stream_format: 'sse' });
  return createClip({
    kind: 'speech',
    blob: wavBlob(res.pcm, res.sampleRate),
    pcm: res.pcm,
    sr: res.sampleRate,
    provenance: {
      route: '/v1/audio/speech',
      params: recorded,
      seed: take.seed,
      voice: voiceLabel(params.voiceRefs.find((r) => r.kind !== 'default') ?? { kind: 'default' }),
      ttfaMs: res.ttfaMs,
      finishReason: res.finishReason,
      usage: res.usage ?? undefined,
    },
    sources: params.voiceRefs.flatMap((r) => (r.kind === 'clip' ? [r.clipId] : [])),
  });
}

/** Best of N: the index of the lowest error rate (ties go to the earliest), or -1 when none was measured. */
export function bestTake(rates: (number | null | undefined)[]): number {
  let best = -1;
  rates.forEach((r, i) => {
    if (r == null) return;
    if (best < 0 || r < (rates[best] as number)) best = i;
  });
  return best;
}

export const formatRate = (rate: number): string => `${(rate * 100).toFixed(1)}%`;

export function keptToast(label: string, rate: number, unit: 'WER' | 'CER'): string {
  return `Kept ${label}: closest to the script (${unit} ${formatRate(rate)})`;
}

/** The generation header: "Harper · 'a calm narrator' · Balanced · seeds 1, 2" (grid: "Grid · Pace × Energy · …"). */
export function summary(gen: Generation, voiceName: string): string {
  const seeds = [...new Set(gen.takes.map((t) => t.seed))];
  const { instructions, variation } = gen.params;
  const parts: string[] = [];
  if (gen.kind === 'grid' && gen.dims) parts.push(`Grid · ${gen.dims.a}${gen.dims.b ? ` × ${gen.dims.b}` : ''}`);
  else parts.push(voiceName);
  if (instructions) parts.push(`'${instructions.length > 40 ? `${instructions.slice(0, 40).trimEnd()}…` : instructions}'`);
  parts.push(variation === 'custom' ? 'Custom' : VARIATION_LABEL[variation]);
  parts.push(`${seeds.length > 1 ? 'seeds' : 'seed'} ${seeds.join(', ')}`);
  return parts.join(' · ');
}

/** Generations shown at the top level (not made from a take that is still listed), newest first. */
export function rootGenerations(gens: Generation[]): Generation[] {
  const takes = new Set(gens.flatMap((g) => g.takes.map((t) => t.clipId).filter(Boolean)));
  return gens.filter((g) => !g.parentTakeId || !takes.has(g.parentTakeId));
}

/** Note generations made from take `clipId`, newest first. */
export function childGenerations(gens: Generation[], clipId: string | null): Generation[] {
  return clipId ? gens.filter((g) => g.parentTakeId === clipId) : [];
}

/** Drops takes that never finished (a reload mid-render) and generations left empty. */
export function pruneUnfinished(gens: Generation[]): Generation[] {
  return gens.map((g) => ({ ...g, takes: g.takes.filter((t) => t.clipId) })).filter((g) => g.takes.length > 0);
}

/**
 * Edit by sentence: the Dialogue title (first 40 chars of the script), the one cast member's name (the first voice's
 * name, "Narrator" for Default) and one line per sentence (tags kept in their sentence).
 */
export function sentencePlan(script: string, voiceName: string, lang?: string): { title: string; castName: string; lines: string[] } {
  const t = script.replace(/\s+/g, ' ').trim();
  return {
    title: t.length > 40 ? `${t.slice(0, 40).trimEnd()}…` : t,
    castName: voiceName === 'Default' ? 'Narrator' : voiceName,
    lines: splitSentences(script, lang),
  };
}
