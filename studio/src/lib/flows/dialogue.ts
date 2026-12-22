/**
 * Dialogue rendering: one `speech` clip per line take, through `runJob`.
 * - Flow off: each line is its own request with only its cast voice; up to 4 lines in parallel.
 * - Flow on: strictly in order; every request carries the whole cast (`voiceFields` in cast order), the input
 *   `[speaker:k]text` and `history` = the keepers of the lines before it (see `historyFor`).
 * "Check lines" transcribes each new take (Heard as) and stores its error rate on the take.
 */
import { isAbort } from '../api/client';
import { streamAudio } from '../api/audio';
import { voiceFields, voiceLabel, type VoiceRef } from '../api/voice-ref';
import { blobToDataUrl } from '../audio/files';
import { wavBlob } from '../audio/wav';
import { heardAs } from '../checks';
import type { DialogueDoc, DialogueLine, LineTake } from '../dialogue';
import { withNote } from '../director';
import { reportError } from '../errors';
import { runJob } from '../jobs.svelte';
import { clipAudio, createClip, defaultClipName, getClipMeta } from '../store/clips.svelte';
import { stripTags } from '../text/tags';
import { samplingFor, WILDCARD, type Sampling } from '../variation';
import { paramsWithRefs, randomSeed } from './speak';

export const NOTE_TOO_LONG = 'Instructions are too long to add a note';

export const FLOW_NEEDS_VOICES = 'Flow mode needs a voice for every speaker';
/** Most seconds of keeper audio a flow request carries as history. */
export const HISTORY_MAX_S = 60;
/** Lines rendered at once when flow is off. */
export const LINE_PARALLEL = 4;
/** Estimated seconds per character for lines without a take (timeline). */
export const EST_S_PER_CHAR = 0.07;

export interface HistoryEntry {
  lineId: string;
  text: string;
  /** 1-based cast index. */
  speaker: number;
  clipId: string;
  duration: number;
}

/** 1-based cast index of a cast member, 0 when it is not in the cast. */
export function speakerIndex(doc: DialogueDoc, castId: string): number {
  return doc.cast.findIndex((c) => c.id === castId) + 1;
}

/** True when flow mode can't render: some cast member has the Default voice. */
export function flowBlocked(doc: DialogueDoc): boolean {
  return doc.cast.some((c) => c.voice.kind === 'default');
}

/**
 * History for line `lineIndex` in flow mode: the last ≤ `flow.contextLines` earlier lines that have a keeper, oldest
 * first, dropping the oldest until their total audio is ≤ 60 s.
 */
export function historyFor(
  doc: DialogueDoc,
  lineIndex: number,
  durationOf: (clipId: string) => number = (id) => getClipMeta(id)?.duration ?? 0,
): HistoryEntry[] {
  const kept = doc.lines
    .slice(0, Math.max(0, lineIndex))
    .filter((l): l is DialogueLine & { keeperClipId: string } => !!l.keeperClipId && speakerIndex(doc, l.castId) > 0);
  const n = Math.max(0, doc.flow.contextLines);
  const entries = (n ? kept.slice(-n) : []).map((l) => ({
    lineId: l.id,
    text: l.text,
    speaker: speakerIndex(doc, l.castId),
    clipId: l.keeperClipId,
    duration: durationOf(l.keeperClipId),
  }));
  let total = entries.reduce((s, e) => s + e.duration, 0);
  while (entries.length && total > HISTORY_MAX_S) total -= entries.shift()?.duration ?? 0;
  return entries;
}

export interface TakeOptions {
  /** Instructions for this take (default: the line's). */
  instructions?: string;
  /** Sampling that replaces the doc's Variation (Wildcard). */
  sampling?: Sampling;
  seed?: number;
  parentTakeId?: string;
  note?: string;
  /** Make the new take the keeper (default true). */
  keep?: boolean;
  onChunk?: (pcm: Float32Array) => void;
  signal?: AbortSignal;
}

function lineAt(doc: DialogueDoc, lineId: string): { line: DialogueLine; index: number } {
  const index = doc.lines.findIndex((l) => l.id === lineId);
  if (index < 0) throw new Error('That line no longer exists');
  return { line: doc.lines[index], index };
}

/** Renders one take of a line → a `speech` clip, appended to the line's takes (and made keeper unless keep:false). */
export async function renderTake(doc: DialogueDoc, lineId: string, opts: TakeOptions = {}): Promise<LineTake> {
  const { line, index } = lineAt(doc, lineId);
  const k = speakerIndex(doc, line.castId);
  const member = doc.cast[k - 1];
  if (!member) throw new Error('This line has no speaker');
  const flow = doc.flow.enabled;
  if (flow && flowBlocked(doc)) throw new Error(FLOW_NEEDS_VOICES);
  const text = line.text.trim();
  const label = `Line ${index + 1} · ${member.name}`;
  return runJob('speech', label, async (jobSignal) => {
    const signal = opts.signal ? AbortSignal.any([jobSignal, opts.signal]) : jobSignal;
    const refs: VoiceRef[] = flow ? doc.cast.map((c) => c.voice) : [member.voice];
    const fields = await voiceFields(refs);
    const seed = opts.seed ?? randomSeed();
    const instructions = (opts.instructions ?? line.instructions ?? '').trim();
    const body: Record<string, unknown> = { input: flow ? `[speaker:${k}]${text}` : text, ...fields };
    if (instructions) body.instructions = instructions;
    if (doc.pauses) body.pauses = true;
    body.seed = seed;
    Object.assign(body, opts.sampling ?? samplingFor(doc.variation, doc.sampling));
    const entries = flow ? historyFor(doc, index) : [];
    if (flow) {
      body.history = await Promise.all(
        entries.map(async (e) => ({ text: e.text, speaker: e.speaker, audio: await blobToDataUrl(await clipAudio(e.clipId, 'reference')) })),
      );
    }
    const res = await streamAudio('/v1/audio/speech', body, opts.onChunk, signal);
    const params = paramsWithRefs(body, fields, refs);
    if (flow) params.history = entries.map((e) => ({ text: e.text, speaker: e.speaker, audio: { clipId: e.clipId } }));
    params.response_format = 'pcm';
    params.sample_rate = res.sampleRate;
    const clip = await createClip({
      kind: 'speech',
      name: defaultClipName('speech', stripTags(text)),
      blob: wavBlob(res.pcm, res.sampleRate),
      pcm: res.pcm,
      sr: res.sampleRate,
      provenance: {
        route: '/v1/audio/speech',
        params,
        seed,
        voice: voiceLabel(member.voice),
        ttfaMs: res.ttfaMs,
        finishReason: res.finishReason,
        usage: res.usage ?? undefined,
      },
    });
    const take: LineTake = { clipId: clip.id, seed };
    if (opts.parentTakeId) take.parentTakeId = opts.parentTakeId;
    if (opts.note) take.note = opts.note;
    // The line may have been deleted meanwhile: the clip stays on the shelf.
    const now = doc.lines.find((l) => l.id === lineId);
    if (now) {
      now.takes.push(take);
      if (opts.keep !== false) {
        now.keeperClipId = clip.id;
        now.stale = false;
      }
    }
    return take;
  });
}

/** Heard as for a line take: stores its WER/CER on the take. */
export async function checkTake(doc: DialogueDoc, lineId: string, clipId: string, script: string): Promise<number> {
  const r = await heardAs(clipId, script);
  const take = doc.lines.find((l) => l.id === lineId)?.takes.find((t) => t.clipId === clipId);
  if (take) {
    take.wer = r.align.rate;
    take.unit = r.align.unit;
  }
  return r.align.rate;
}

export interface RenderOptions {
  signal?: AbortSignal;
  /** Streams the take of a single-line render (autoplay). */
  onChunk?: (pcm: Float32Array) => void;
}

/**
 * Renders the given lines (in document order): in parallel (4 at a time) with flow off, strictly in order with flow on.
 * Resolves once every take and its check is done; rejects with the first error (flow on stops at it).
 */
export async function renderLines(doc: DialogueDoc, lineIds: string[], opts: RenderOptions = {}): Promise<LineTake[]> {
  if (doc.flow.enabled && flowBlocked(doc)) throw new Error(FLOW_NEEDS_VOICES);
  const wanted = new Set(lineIds);
  const ids = doc.lines.filter((l) => wanted.has(l.id) && l.text.trim()).map((l) => l.id);
  const takes: LineTake[] = [];
  const checks: Promise<unknown>[] = [];
  const errors: unknown[] = [];
  const one = async (id: string) => {
    const script = lineAt(doc, id).line.text;
    const take = await renderTake(doc, id, { signal: opts.signal, onChunk: ids.length === 1 ? opts.onChunk : undefined });
    takes.push(take);
    if (doc.checkTakes) checks.push(checkTake(doc, id, take.clipId, script).catch((e) => reportError(e)));
  };
  if (doc.flow.enabled) {
    for (const id of ids) {
      opts.signal?.throwIfAborted();
      await one(id);
    }
  } else {
    const queue = [...ids];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        if (opts.signal?.aborted) return;
        await one(id).catch((e) => errors.push(e));
      }
    };
    await Promise.all(Array.from({ length: Math.min(LINE_PARALLEL, queue.length) }, worker));
  }
  await Promise.allSettled(checks);
  const err = errors.find((e) => !isAbort(e)) ?? errors[0];
  if (err) throw err;
  return takes;
}

/** Instructions a take was rendered with (from its clip's provenance). */
export function takeInstructions(clipId: string): string {
  const v = getClipMeta(clipId)?.provenance.params.instructions;
  return typeof v === 'string' ? v : '';
}

/**
 * A director's note on a line take: 3 new takes with the parent's instructions plus the note (A and B with the doc's
 * Variation, C the Wildcard). Notes stack: a note on a noted take builds on that take's instructions; on an original
 * take the base is the line's instructions. With "Check lines" the keeper becomes the lowest error rate (ties: the
 * earliest), else take A.
 */
export async function renderNote(doc: DialogueDoc, lineId: string, parent: LineTake, note: string, opts: RenderOptions = {}): Promise<LineTake[]> {
  const { line } = lineAt(doc, lineId);
  const base = parent.note ? takeInstructions(parent.clipId) : (line.instructions ?? '');
  const instructions = withNote(base, note);
  if (instructions === null) throw new Error(NOTE_TOO_LONG);
  const script = line.text;
  const takes = await Promise.all(
    [0, 1, 2].map((i) =>
      renderTake(doc, lineId, {
        instructions,
        parentTakeId: parent.clipId,
        note,
        keep: false,
        sampling: i === 2 ? { ...WILDCARD } : undefined,
        signal: opts.signal,
        onChunk: i === 0 ? opts.onChunk : undefined,
      }),
    ),
  );
  let best = takes[0];
  if (doc.checkTakes) {
    const rates = await Promise.all(
      takes.map((t) =>
        checkTake(doc, lineId, t.clipId, script).catch((e) => {
          reportError(e);
          return Infinity;
        }),
      ),
    );
    const min = Math.min(...rates);
    if (Number.isFinite(min)) best = takes[rates.indexOf(min)];
  }
  const now = doc.lines.find((l) => l.id === lineId);
  if (now) {
    now.keeperClipId = best.clipId;
    now.stale = false;
  }
  return takes;
}

/** True for a Wildcard take (a director's note take rendered with the Wildcard sampling). */
export function isWildcard(take: LineTake): boolean {
  const p = getClipMeta(take.clipId)?.provenance.params;
  return !!take.note && p?.temperature === WILDCARD.temperature && p?.top_p === WILDCARD.top_p;
}

/** Lines that Render all renders: stale ones and ones without takes. */
export function linesToRender(doc: DialogueDoc): string[] {
  return doc.lines.filter((l) => l.text.trim() && (l.stale || !l.takes.length || !l.keeperClipId)).map((l) => l.id);
}

/** Seconds a line takes on the timeline: its keeper's duration, else 0.07 s per char. */
export function lineSeconds(line: DialogueLine, durationOf: (clipId: string) => number | undefined = (id) => getClipMeta(id)?.duration): { seconds: number; estimated: boolean } {
  const d = line.keeperClipId ? durationOf(line.keeperClipId) : undefined;
  if (d !== undefined) return { seconds: d, estimated: false };
  return { seconds: Math.max(0.3, stripTags(line.text).length * EST_S_PER_CHAR), estimated: true };
}
