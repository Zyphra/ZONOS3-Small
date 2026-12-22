/**
 * Pure helpers of the Sound workspace: the continuation window of an extend chain, which check an extension gets,
 * the seeds of N variations and the Variation preset a handed-off sampling matches.
 */
import type { Pcm } from '../../lib/audio/mix';
import type { ClipKind, ClipMeta } from '../../lib/store/types';
import { VARIATIONS, type Sampling, type Variation, type VariationState } from '../../lib/variation';

/**
 * The last `maxS` seconds of `parts` laid end to end, as slices of each part (oldest first, each at its own rate).
 * Parts that end before the window starts are left out.
 */
export function tailSlices(parts: Pcm[], maxS: number): Pcm[] {
  const out: Pcm[] = [];
  let left = maxS;
  for (let i = parts.length - 1; i >= 0 && left > 0; i--) {
    const { pcm, sr } = parts[i];
    const n = Math.min(pcm.length, Math.round(left * sr));
    if (n > 0) out.unshift({ pcm: pcm.subarray(pcm.length - n), sr });
    left -= n / sr;
  }
  return out;
}

const SPEECH_KINDS: Partial<Record<ClipKind, true>> = { speech: true, recording: true, upload: true, turn: true };

/** An extension is checked by transcription when the chain continues speech that has a transcript, else by caption. */
export function extensionCheck(source: ClipMeta | undefined): 'transcript' | 'caption' {
  return source && SPEECH_KINDS[source.kind] && source.notes.some((n) => n.kind === 'transcript') ? 'transcript' : 'caption';
}

/** Seeds of `n` takes: the locked seed and the ones after it, else `n` random seeds. */
export function seedsFor(n: number, locked: number | null, random: () => number): number[] {
  return Array.from({ length: n }, (_, i) => (locked == null ? random() : locked + i));
}

const sameSampling = (a: Sampling, b: Sampling): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof Sampling)[]);
  return [...keys].every((k) => a[k] === b[k]);
};

/** The Variation preset whose values equal `sampling` (Remix hands those over), else Custom with the slider values. */
export function presetFor(sampling: Sampling): { variation: VariationState; sampling: Sampling } {
  const set: Sampling = {};
  for (const [k, v] of Object.entries(sampling) as [keyof Sampling, number | undefined][]) if (v != null) set[k] = v;
  for (const v of Object.keys(VARIATIONS) as Variation[]) if (sameSampling(VARIATIONS[v], set)) return { variation: v, sampling: {} };
  return { variation: 'custom', sampling: set };
}

/** The Stitch button text: "Stitch: source + 2 kept (24.0 s)". */
export function stitchLabel(hasSource: boolean, kept: number, seconds: number): string {
  return `Stitch: ${hasSource ? 'source + ' : ''}${kept} kept (${seconds.toFixed(1)} s)`;
}
