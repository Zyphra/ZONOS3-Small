/**
 * Sound workspace state and actions. The settings, results and the extend chain are session state: they live in
 * this module so they survive leaving and coming back to Sound; every result is also a shelf clip.
 */
import { continueAudio, streamAudio, type AudioResult } from '../../lib/api/audio';
import { isAbort } from '../../lib/api/client';
import type { Pcm } from '../../lib/audio/mix';
import { concat } from '../../lib/audio/mix';
import { toRate } from '../../lib/audio/resample';
import { streamStart, type LiveHandle } from '../../lib/audio/transport.svelte';
import { wavBlob } from '../../lib/audio/wav';
import { captionCheck } from '../../lib/checks';
import { formatDuration } from '../../lib/clip-kinds';
import { reportError } from '../../lib/errors';
import { transcribeClip } from '../../lib/flows/notes';
import { CONTINUE_CONTEXT_S, randomSeed } from '../../lib/flows/speak';
import type { SoundIntent } from '../../lib/handoff.svelte';
import { runJob } from '../../lib/jobs.svelte';
import { soundRequest } from '../../lib/sound-prompt';
import { clipPcm, createClip, defaultClipName, getClipMeta, newId, softDelete } from '../../lib/store/clips.svelte';
import { prefs } from '../../lib/store/prefs.svelte';
import type { ClipMeta } from '../../lib/store/types';
import { toast } from '../../lib/toasts.svelte';
import { samplingFor, type Sampling, type VariationState } from '../../lib/variation';
import { extensionCheck, presetFor, seedsFor, tailSlices } from './chain';

const RATE = 44100;

export type Tab = 'generate' | 'continue';
export type SeedMode = 'random' | 'locked';
type Status = 'running' | 'done' | 'error' | 'stopped';

export interface Take {
  id: string;
  seed: number;
  clipId: string | null;
  status: Status;
  /** Seconds of audio received so far. */
  received: number;
  checking: boolean;
}

export interface Generation {
  id: string;
  prompt: string;
  seconds: number;
  sampling: Sampling;
  takes: Take[];
}

export interface Extension {
  id: string;
  seed: number;
  seconds: number;
  clipId: string | null;
  status: 'running' | 'pending' | 'kept' | 'error' | 'stopped';
  received: number;
  checking: boolean;
  /** Shows the large Wave | Spectrum view. */
  expanded: boolean;
}

export const EXAMPLES = [
  'Heavy rain on a tin roof, distant thunder',
  'A busy café: espresso machine hissing, cups clinking, soft chatter',
  'Footsteps on gravel, slowing down',
  'An old wooden door creaking open',
];

export const ui = $state({ tab: 'generate' as Tab });

export const gen = $state({
  prompt: '',
  seconds: 8,
  variations: 1,
  variation: 'balanced' as VariationState,
  sampling: {} as Sampling,
  seedMode: 'random' as SeedMode,
  lockedSeed: null as number | null,
  results: [] as Generation[],
});

export const chain = $state({
  sourceId: null as string | null,
  extensions: [] as Extension[],
  seconds: 8,
  variation: 'balanced' as VariationState,
  sampling: {} as Sampling,
  seedMode: 'random' as SeedMode,
  lockedSeed: null as number | null,
  stitchedId: null as string | null,
  stitching: false,
});

const short = (s: string, n = 32) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Streams take audio to the speakers when Autoplay is on. */
function liveFor(audible: boolean, label: string): LiveHandle | null {
  return audible && prefs.autoplay ? streamStart(label) : null;
}

/** Saves a finished stream as a clip and hands the clip to the live stream. */
async function saveAudio(
  res: AudioResult,
  kind: 'sound' | 'continuation',
  route: string,
  params: Record<string, unknown>,
  seed: number,
  extra: { name?: string; sources?: string[] },
): Promise<ClipMeta> {
  return createClip({
    kind,
    name: extra.name,
    blob: wavBlob(res.pcm, res.sampleRate),
    pcm: res.pcm,
    sr: res.sampleRate,
    provenance: {
      route,
      params: { ...params, response_format: 'pcm', sample_rate: res.sampleRate },
      seed,
      ttfaMs: res.ttfaMs,
      finishReason: res.finishReason,
      usage: res.usage ?? undefined,
    },
    sources: extra.sources,
  });
}

/* ── Generate ─────────────────────────────────────────── */

export async function generate(): Promise<void> {
  const prompt = gen.prompt.trim();
  if (!prompt) return;
  const sampling = samplingFor(gen.variation, gen.sampling);
  const seeds = seedsFor(gen.variations, gen.seedMode === 'locked' ? gen.lockedSeed : null, randomSeed);
  gen.results.unshift({
    id: newId(),
    prompt,
    seconds: gen.seconds,
    sampling,
    takes: seeds.map((seed) => ({ id: newId(), seed, clipId: null, status: 'running', received: 0, checking: false })),
  });
  const g = gen.results[0];
  await Promise.all(g.takes.map((t, i) => renderTake(g, t, i === 0)));
}

async function renderTake(g: Generation, t: Take, audible: boolean): Promise<void> {
  t.status = 'running';
  t.received = 0;
  const body = { ...soundRequest(g.prompt, g.seconds), seed: t.seed, ...g.sampling };
  const live = liveFor(audible, g.prompt);
  try {
    const res = await runJob('sound', `Sound · ${short(g.prompt)}`, (signal) =>
      streamAudio(
        '/v1/audio/generations',
        body,
        (pcm) => {
          t.received += pcm.length / RATE;
          live?.push(pcm);
        },
        signal,
      ),
    );
    const name = defaultClipName('sound', g.prompt);
    const clip = await saveAudio(res, 'sound', '/v1/audio/generations', body, t.seed, { name });
    live?.setClipId(clip.id);
    live?.end();
    t.clipId = clip.id;
    t.status = 'done';
    if (prefs.checkTakes) await caption(t, clip.id);
  } catch (err) {
    live?.stop();
    t.status = isAbort(err) ? 'stopped' : 'error';
    reportError(err, () => void renderTake(g, t, false));
  }
}

async function caption(target: { checking: boolean }, clipId: string): Promise<void> {
  target.checking = true;
  try {
    await captionCheck(clipId);
  } catch (err) {
    reportError(err, () => void caption(target, clipId));
  } finally {
    target.checking = false;
  }
}

/** Runs the caption check of a result on demand (when the automatic check is off or failed). */
export function checkTake(t: Take): void {
  if (t.clipId && !t.checking) void caption(t, t.clipId);
}

/* ── Continue (extend chain) ──────────────────────────── */

/** The clips stitched so far: the source, then the kept extensions in order. */
export function chainParts(): string[] {
  const kept = chain.extensions.filter((e) => e.status === 'kept' && e.clipId).map((e) => e.clipId as string);
  return chain.sourceId ? [chain.sourceId, ...kept] : kept;
}

/** An extension is running or waiting for Keep / Reroll / Discard. */
export function chainBusy(): boolean {
  return chain.extensions.some((e) => e.status === 'running' || e.status === 'pending');
}

/** Starts a new chain from `id` (null: from silence). The old chain's clips stay on the shelf. */
export function setSource(id: string | null): void {
  if (id === chain.sourceId) return;
  chain.sourceId = id;
  chain.extensions = [];
  chain.stitchedId = null;
}

function chainName(): string {
  const src = chain.sourceId ? getClipMeta(chain.sourceId) : undefined;
  return src?.name ?? 'From silence';
}

async function at44k(parts: Pcm[]): Promise<Float32Array> {
  return concat(await Promise.all(parts.map((p) => toRate(p.pcm, p.sr, RATE))));
}

/** Extends the chain by `seconds` with a new pending extension (seed: the locked one, else random). */
export async function extend(seconds = chain.seconds, seed?: number): Promise<void> {
  if (chainBusy()) return;
  const parts = chainParts();
  const s = seed ?? (chain.seedMode === 'locked' && chain.lockedSeed != null ? chain.lockedSeed : randomSeed());
  chain.extensions.push({ id: newId(), seed: s, seconds, clipId: null, status: 'running', received: 0, checking: false, expanded: false });
  const ext = chain.extensions[chain.extensions.length - 1];
  await renderExtension(ext, parts, samplingFor(chain.variation, chain.sampling));
}

async function renderExtension(ext: Extension, parts: string[], sampling: Sampling): Promise<void> {
  const base = chainName();
  const source = chain.sourceId ? getClipMeta(chain.sourceId) : undefined;
  const n = parts.length - (chain.sourceId ? 1 : 0) + 1;
  const name = `${base} · extension ${n}`;
  const live = liveFor(true, name);
  const onChunk = (pcm: Float32Array) => {
    ext.received += pcm.length / RATE;
    live?.push(pcm);
  };
  try {
    const clip = await runJob('continue', `Extend +${ext.seconds} s · ${short(base)}`, async (signal) => {
      if (!parts.length) {
        const body = { prompt: '', max_seconds: ext.seconds, seed: ext.seed, ...sampling };
        const res = await streamAudio('/v1/audio/generations', body, onChunk, signal);
        return saveAudio(res, 'continuation', '/v1/audio/generations', body, ext.seed, { name });
      }
      const slices = tailSlices(await Promise.all(parts.map((id) => clipPcm(id))), CONTINUE_CONTEXT_S);
      const window = await at44k(slices);
      const fields = { max_seconds: ext.seconds, seed: ext.seed, ...sampling };
      const res = await continueAudio(wavBlob(window, RATE), fields, onChunk, signal);
      const file = { clipIds: parts, seconds: Math.round((window.length / RATE) * 100) / 100 };
      return saveAudio(res, 'continuation', '/v1/audio/continuations', { file, ...fields }, ext.seed, { name, sources: parts });
    });
    live?.setClipId(clip.id);
    live?.end();
    ext.clipId = clip.id;
    ext.status = 'pending';
    await checkExtension(ext, clip.id, extensionCheck(source));
  } catch (err) {
    live?.stop();
    ext.status = isAbort(err) ? 'stopped' : 'error';
    reportError(err, () => {
      if (!chainBusy()) {
        ext.status = 'running';
        ext.received = 0;
        void renderExtension(ext, parts, sampling);
      }
    });
  }
}

async function checkExtension(ext: Extension, clipId: string, kind: 'transcript' | 'caption'): Promise<void> {
  if (kind === 'caption') return caption(ext, clipId);
  ext.checking = true;
  try {
    await runJob('transcribe', `Heard as · ${getClipMeta(clipId)?.name ?? 'extension'}`, (signal) =>
      transcribeClip(clipId, { speakerLabels: false, pauses: false }, undefined, signal),
    );
  } catch (err) {
    reportError(err, () => void checkExtension(ext, clipId, kind));
  } finally {
    ext.checking = false;
  }
}

export function keep(ext: Extension): void {
  ext.status = 'kept';
  chain.stitchedId = null;
}

/** Drops an extension from the chain; its clip leaves the shelf (with Undo). */
export function discard(ext: Extension): void {
  const i = chain.extensions.indexOf(ext);
  if (i >= 0) chain.extensions.splice(i, 1);
  if (ext.status === 'kept') chain.stitchedId = null;
  if (ext.clipId) softDelete(ext.clipId);
}

/** Discards a pending extension and asks for another of the same length with a new seed. */
export function reroll(ext: Extension): void {
  discard(ext);
  void extend(ext.seconds, randomSeed());
}

/** Seconds the stitch would last. */
export function chainSeconds(): number {
  return chainParts().reduce((s, id) => s + (getClipMeta(id)?.duration ?? 0), 0);
}

/** Source + kept extensions, end to end at 44.1 kHz → a `stitch` clip whose sources are all of them. */
export async function stitch(): Promise<void> {
  const ids = chainParts();
  if (ids.length < 2 || chain.stitching) return;
  chain.stitching = true;
  try {
    const pcm = await at44k(await Promise.all(ids.map((id) => clipPcm(id))));
    const clip = await createClip({
      kind: 'stitch',
      name: `${chainName()} · stitched`,
      blob: wavBlob(pcm, RATE),
      pcm,
      sr: RATE,
      provenance: { route: 'stitch', params: { clips: ids, gapSec: 0, sample_rate: RATE } },
      sources: ids,
    });
    chain.stitchedId = clip.id;
    toast(`Stitched ${formatDuration(clip.duration)} into a new clip`, { kind: 'ok' });
  } catch (err) {
    reportError(err, () => void stitch());
  } finally {
    chain.stitching = false;
  }
}

/* ── Handoff ──────────────────────────────────────────── */

/** Applies an intent from another workspace (Sound like this, Remix). */
export function applyIntent(h: SoundIntent): void {
  ui.tab = h.tab;
  const target = h.tab === 'generate' ? gen : chain;
  if (h.prompt != null) gen.prompt = h.prompt;
  if (h.maxSeconds != null) {
    if (h.tab === 'generate') gen.seconds = Math.min(60, Math.max(1, Math.round(h.maxSeconds)));
    else chain.seconds = Math.min(30, Math.max(2, Math.round(h.maxSeconds)));
  }
  if (h.seed != null) {
    target.seedMode = 'locked';
    target.lockedSeed = h.seed;
  }
  if (h.sampling) {
    const p = presetFor(h.sampling);
    target.variation = p.variation;
    target.sampling = p.sampling;
  }
  if (h.sourceClipId) setSource(h.sourceClipId);
}
