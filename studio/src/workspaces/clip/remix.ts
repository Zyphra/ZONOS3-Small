/**
 * Remix: the workspace intent that re-creates a clip's request from its provenance (Clips → Clip detail → Remix).
 * Only speech, generations and continuations can be remixed.
 */
import type { VoiceRef } from '../../lib/api/voice-ref';
import type { SoundIntent, SpeakIntent } from '../../lib/handoff.svelte';
import { parseSoundRequest } from '../../lib/sound-prompt';
import type { ClipMeta } from '../../lib/store/types';
import { VARIATIONS, type Sampling, type Variation, type VariationState } from '../../lib/variation';

export type RemixIntent = { to: 'speak'; intent: SpeakIntent } | { to: 'sound'; intent: SoundIntent };

const SAMPLING_KEYS = ['temperature', 'top_p', 'top_k', 'repetition_penalty'] as const;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The sampling fields a request sent. */
export function samplingOf(params: Record<string, unknown>): Sampling {
  const out: Sampling = {};
  for (const k of SAMPLING_KEYS) {
    const v = num(params[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** A preset when the sent sampling is exactly one (nothing sent = Balanced), else Custom with the values. */
export function variationOf(sampling: Sampling): { variation: VariationState; sampling: Sampling } {
  const keys = Object.keys(sampling) as (keyof Sampling)[];
  for (const [name, preset] of Object.entries(VARIATIONS) as [Variation, Sampling][]) {
    const pk = Object.keys(preset) as (keyof Sampling)[];
    if (pk.length === keys.length && pk.every((k) => preset[k] === sampling[k])) return { variation: name, sampling: {} };
  }
  return { variation: 'custom', sampling };
}

/** A `{clipId, start?, end?}` ref recorded in place of request audio. */
function clipRef(v: unknown): VoiceRef | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as { clipId?: unknown; start?: unknown; end?: unknown };
  if (typeof r.clipId !== 'string') return null;
  const ref: VoiceRef = { kind: 'clip', clipId: r.clipId };
  const start = num(r.start);
  const end = num(r.end);
  if (start !== undefined) ref.start = start;
  if (end !== undefined) ref.end = end;
  return ref;
}

/** Voice refs from speech params: `voice` → registered, `ref_audio` → clip, then each of `references` in order. */
export function voiceRefsOf(params: Record<string, unknown>): VoiceRef[] {
  const refs: VoiceRef[] = [];
  const voice = str(params.voice);
  if (voice) refs.push({ kind: 'registered', name: voice });
  else {
    const first = clipRef(params.ref_audio);
    if (first) refs.push(first);
  }
  if (Array.isArray(params.references)) {
    for (const r of params.references as unknown[]) {
      if (!r || typeof r !== 'object') continue;
      const item = r as { voice?: unknown; audio?: unknown };
      const name = str(item.voice);
      const ref = name ? ({ kind: 'registered', name } as VoiceRef) : clipRef(item.audio);
      if (ref) refs.push(ref);
    }
  }
  return refs.length ? refs : [{ kind: 'default' }];
}

/** The Remix intent for a clip, or null when its route cannot be remixed. */
export function remixIntent(meta: ClipMeta): RemixIntent | null {
  const { route, params } = meta.provenance;
  const seed = num(meta.provenance.seed) ?? num(params.seed);
  const sampling = samplingOf(params);
  switch (route) {
    case '/v1/audio/speech': {
      const tokens = num(params.max_new_tokens);
      return {
        to: 'speak',
        intent: {
          script: str(params.input) ?? '',
          voiceRefs: voiceRefsOf(params),
          instructions: str(params.instructions) ?? '',
          pauses: params.pauses === true,
          ...variationOf(sampling),
          seed,
          variations: 1,
          maxSeconds: tokens !== undefined ? Math.round(tokens / 15) : null,
        },
      };
    }
    case '/v1/audio/generations': {
      const asked = parseSoundRequest(str(params.prompt) ?? '', num(params.max_seconds));
      return {
        to: 'sound',
        intent: { tab: 'generate', prompt: asked.prompt, maxSeconds: asked.seconds, seed, sampling },
      };
    }
    case '/v1/audio/continuations':
      return {
        to: 'sound',
        intent: { tab: 'continue', sourceClipId: meta.sources[0], maxSeconds: num(params.max_seconds), seed, sampling },
      };
    default:
      return null;
  }
}
