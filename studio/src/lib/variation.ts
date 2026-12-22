/**
 * Perceptual variation presets for audio routes (Speak, Dialogue, Sound). Balanced sends nothing, so the server's
 * defaults apply. Moving any raw slider is the "custom" state: exactly the slider values are sent.
 */

export interface Sampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  repetition_penalty?: number;
}

export type Variation = 'steady' | 'balanced' | 'adventurous';
export type VariationState = Variation | 'custom';

export const VARIATIONS: Record<Variation, Sampling> = {
  steady: { temperature: 0.6, top_p: 0.6 },
  balanced: {},
  adventurous: { temperature: 0.95, top_p: 0.85 },
};

export const VARIATION_LABEL: Record<Variation, string> = { steady: 'Steady', balanced: 'Balanced', adventurous: 'Adventurous' };

export const VARIATION_CAPTION: Record<Variation, string> = {
  steady: 'T 0.6 · p 0.6',
  balanced: 'server default · T 0.75 · p 0.69',
  adventurous: 'T 0.95 · p 0.85',
};

/** The director's-note Wildcard take: same note, more variation. */
export const WILDCARD: Sampling = { temperature: 1.0, top_p: 0.9 };

/** Server defaults of the audio routes, shown as slider ticks. */
export const AUDIO_DEFAULTS: Required<Sampling> = { temperature: 0.75, top_k: 80, top_p: 0.69, repetition_penalty: 2.4 };

/** True when any raw slider holds a value. */
export function isCustom(sliders: Sampling): boolean {
  return Object.values(sliders).some((v) => v != null);
}

/** What to send: the slider values when any is set, else the preset's values. */
export function samplingFor(variation: VariationState, sliders: Sampling): Sampling {
  if (isCustom(sliders)) {
    const out: Sampling = {};
    for (const [k, v] of Object.entries(sliders) as [keyof Sampling, number | undefined][]) if (v != null) out[k] = v;
    return out;
  }
  return variation === 'custom' ? {} : { ...VARIATIONS[variation] };
}
