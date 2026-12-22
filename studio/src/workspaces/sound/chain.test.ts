import { describe, expect, it } from 'vitest';
import type { ClipMeta } from '../../lib/store/types';
import { extensionCheck, presetFor, seedsFor, stitchLabel, tailSlices } from './chain';

const tone = (seconds: number, sr: number, value: number) => ({ pcm: new Float32Array(Math.round(seconds * sr)).fill(value), sr });

function meta(kind: ClipMeta['kind'], noteKinds: ClipMeta['notes'][number]['kind'][] = []): ClipMeta {
  return {
    id: 'c',
    name: 'c',
    kind,
    created: 0,
    duration: 1,
    sampleRate: 44100,
    mime: 'audio/wav',
    peaks: [],
    provenance: { route: 'upload', params: {} },
    sources: [],
    notes: noteKinds.map((k, i) => ({ id: String(i), kind: k, text: 't', params: {}, created: i })),
    speakerNames: {},
  };
}

describe('tailSlices', () => {
  it('keeps everything when the chain is shorter than the window', () => {
    const out = tailSlices([tone(4, 16000, 1), tone(8, 44100, 2)], 30);
    expect(out.map((p) => p.pcm.length / p.sr)).toEqual([4, 8]);
  });

  it('cuts the window from the end, across parts at their own rates', () => {
    const out = tailSlices([tone(20, 16000, 1), tone(8, 44100, 2), tone(8, 44100, 3)], 30);
    expect(out.map((p) => p.pcm.length / p.sr)).toEqual([14, 8, 8]);
    expect(out[0].pcm[0]).toBe(1);
    expect(out[0].sr).toBe(16000);
    expect(out[2].pcm[0]).toBe(3);
  });

  it('drops parts that end before the window', () => {
    const out = tailSlices([tone(5, 44100, 1), tone(40, 44100, 2)], 30);
    expect(out).toHaveLength(1);
    expect(out[0].pcm.length).toBe(30 * 44100);
  });
});

describe('extensionCheck', () => {
  it('transcribes speech that has a transcript', () => {
    expect(extensionCheck(meta('recording', ['transcript']))).toBe('transcript');
    expect(extensionCheck(meta('speech', ['heard', 'transcript']))).toBe('transcript');
  });
  it('captions sounds, untranscribed speech and the silence start', () => {
    expect(extensionCheck(meta('sound', ['transcript']))).toBe('caption');
    expect(extensionCheck(meta('upload', ['caption']))).toBe('caption');
    expect(extensionCheck(undefined)).toBe('caption');
  });
});

describe('seedsFor', () => {
  it('counts up from a locked seed', () => {
    expect(seedsFor(3, 41, () => 7)).toEqual([41, 42, 43]);
  });
  it('draws a random seed per take', () => {
    let n = 0;
    expect(seedsFor(2, null, () => ++n)).toEqual([1, 2]);
  });
});

describe('presetFor', () => {
  it('recognizes the presets', () => {
    expect(presetFor({ temperature: 0.6, top_p: 0.6 })).toEqual({ variation: 'steady', sampling: {} });
    expect(presetFor({})).toEqual({ variation: 'balanced', sampling: {} });
    expect(presetFor({ temperature: 0.95, top_p: 0.85 })).toEqual({ variation: 'adventurous', sampling: {} });
  });
  it('keeps anything else as slider values', () => {
    expect(presetFor({ temperature: 0.6 })).toEqual({ variation: 'custom', sampling: { temperature: 0.6 } });
  });
});

it('labels the stitch', () => {
  expect(stitchLabel(true, 2, 24)).toBe('Stitch: source + 2 kept (24.0 s)');
  expect(stitchLabel(false, 2, 16)).toBe('Stitch: 2 kept (16.0 s)');
});
