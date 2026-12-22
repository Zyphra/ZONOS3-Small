import { describe, expect, it } from 'vitest';
import { magnitudes, hann } from './audio/fft';
import { computeSpectrogram, SPEC_BINS } from './audio/spectrogram';
import { withNote } from './director';
import { DIMENSIONS, dimension, gridCells } from './grid';
import { lineageTree } from './lineage';
import { splitSentences } from './sentences';
import type { ClipMeta } from './store/types';
import { samplingFor } from './variation';

describe('director notes', () => {
  it('appends the chip sentence', () => {
    expect(withNote('A narrator.', 'Slower')).toBe('A narrator. Speak more slowly.');
  });
  it('adds a period to free text and rejects results over 4096 chars', () => {
    expect(withNote('', 'make it sadder')).toBe('make it sadder.');
    expect(withNote('x'.repeat(4090), 'Slower')).toBeNull();
  });
});

describe('delivery grid', () => {
  it('makes 9 cells with combined instructions', () => {
    const cells = gridCells('A narrator.', dimension('Pace'), dimension('Energy'));
    expect(cells).toHaveLength(9);
    const texts = cells.map((c) => c.instructions);
    expect(texts).toContain('A narrator. Slow pace. Excited, high energy.');
    expect(texts).toContain('A narrator.');
    const slowExcited = cells.find((c) => c.labels[0] === 'slow' && c.labels[1] === 'excited');
    expect(slowExcited).toMatchObject({ col: 0, row: 2 });
  });
  it('makes 3 cells for one dimension', () => {
    expect(gridCells('', DIMENSIONS[3]).map((c) => c.instructions)).toEqual(['Whispering.', '', 'Projecting, as if to a room.']);
  });
});

describe('sentences', () => {
  it('splits into sentences', () => {
    expect(splitSentences('One fish. Two fish. Red fish.')).toEqual(['One fish.', 'Two fish.', 'Red fish.']);
  });
  it('keeps a pause tag inside a sentence', () => {
    const s = splitSentences('We leave at seven. [pause:0.5] I know, I know.');
    expect(s).toHaveLength(2);
    expect(s[1]).toBe('[pause:0.5] I know, I know.');
  });
});

const clip = (id: string, created: number, sources: string[] = []): ClipMeta => ({
  id,
  name: id,
  kind: 'speech',
  created,
  duration: 1,
  sampleRate: 44100,
  mime: 'audio/wav',
  peaks: [],
  provenance: { route: '/v1/audio/speech', params: {} },
  sources,
  notes: [],
  speakerNames: {},
});

describe('lineage', () => {
  it('nests children under sources[0], newest first', () => {
    const tree = lineageTree([clip('a', 1), clip('b', 2, ['a']), clip('c', 3, ['a']), clip('d', 4, ['c'])]);
    expect(tree.map((n) => n.clip.id)).toEqual(['a']);
    expect(tree[0].children.map((n) => n.clip.id)).toEqual(['c', 'b']);
    expect(tree[0].children[0].children.map((n) => n.clip.id)).toEqual(['d']);
  });
  it('makes a clip whose source is missing a root', () => {
    const tree = lineageTree([clip('a', 1), clip('b', 2, ['gone'])]);
    expect(tree.map((n) => n.clip.id)).toEqual(['b', 'a']);
  });
  it('survives a cycle', () => {
    const tree = lineageTree([clip('a', 1, ['b']), clip('b', 2, ['a'])]);
    const ids = new Set<string>();
    const walk = (ns: typeof tree) => ns.forEach((n) => (ids.add(n.clip.id), walk(n.children)));
    walk(tree);
    expect([...ids].sort()).toEqual(['a', 'b']);
  });
});

describe('variation', () => {
  it('maps presets to sampling', () => {
    expect(samplingFor('steady', {})).toEqual({ temperature: 0.6, top_p: 0.6 });
    expect(samplingFor('balanced', {})).toEqual({});
    expect(samplingFor('adventurous', {})).toEqual({ temperature: 0.95, top_p: 0.85 });
  });
  it('sends exactly the moved sliders', () => {
    expect(samplingFor('steady', { top_k: 40 })).toEqual({ top_k: 40 });
  });
});

describe('fft', () => {
  it('peaks at the bin nearest 1 kHz for a 1 kHz sine', () => {
    const n = 2048;
    const sr = 44100;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * 1000 * i) / sr);
    const mag = magnitudes(x, hann(n));
    let best = 0;
    for (let k = 1; k < mag.length; k++) if (mag[k] > mag[best]) best = k;
    expect(best).toBe(Math.round((1000 * n) / sr));
  });
  it('spectrogram puts a tone in the right log bin and floors the rest', () => {
    const sr = 16000;
    const x = new Float32Array(sr);
    for (let i = 0; i < x.length; i++) x[i] = Math.sin((2 * Math.PI * 1000 * i) / sr);
    const spec = computeSpectrogram(x, sr);
    const row = spec.data.subarray(SPEC_BINS * 2, SPEC_BINS * 3);
    let best = 0;
    for (let b = 1; b < SPEC_BINS; b++) if (row[b] > row[best]) best = b;
    const fLo = 40 * Math.pow(8000 / 40, best / SPEC_BINS);
    const fHi = 40 * Math.pow(8000 / 40, (best + 1) / SPEC_BINS);
    expect(fLo).toBeLessThanOrEqual(1010);
    expect(fHi).toBeGreaterThanOrEqual(990);
    expect(row[0]).toBeLessThan(64);
  });
});
