/**
 * Log-frequency spectrogram: Hann window of 2048 samples (1024 when sr ≤ 24 kHz), hop = window / 4, magnitude in dB
 * floored at -90 dB below the clip's maximum, mapped to 160 log-spaced bins from 40 Hz to sr/2, quantised to 0..255.
 * Runs in spectrogram.worker.ts; exported for tests.
 */
import { hann, magnitudes } from './fft';

export const SPEC_BINS = 160;
export const SPEC_FMIN = 40;
export const SPEC_FLOOR_DB = -90;

export interface Spectrogram {
  /** frames × SPEC_BINS, row-major, 0 = floor, 255 = max; bin 0 is the lowest frequency. */
  data: Uint8Array;
  frames: number;
  bins: number;
  /** Seconds between frames. */
  hop: number;
  sampleRate: number;
}

export function computeSpectrogram(pcm: Float32Array, sampleRate: number): Spectrogram {
  const win = sampleRate <= 24000 ? 1024 : 2048;
  const hop = win / 4;
  const frames = Math.max(1, Math.floor((pcm.length - win) / hop) + 1);
  const w = hann(win);
  const nyq = sampleRate / 2;
  // For each output bin, the FFT bin range [lo, hi) it covers.
  const edges = new Float32Array(SPEC_BINS + 1);
  for (let b = 0; b <= SPEC_BINS; b++) edges[b] = SPEC_FMIN * Math.pow(nyq / SPEC_FMIN, b / SPEC_BINS);
  const binHz = sampleRate / win;
  const db = new Float32Array(frames * SPEC_BINS);
  let max = -Infinity;
  const frame = new Float32Array(win);
  for (let f = 0; f < frames; f++) {
    const off = f * hop;
    frame.fill(0);
    frame.set(pcm.subarray(off, Math.min(pcm.length, off + win)));
    const mag = magnitudes(frame, w);
    for (let b = 0; b < SPEC_BINS; b++) {
      const lo = Math.max(1, Math.floor(edges[b] / binHz));
      const hi = Math.max(lo + 1, Math.ceil(edges[b + 1] / binHz));
      let m = 0;
      for (let k = lo; k < hi && k < mag.length; k++) if (mag[k] > m) m = mag[k];
      const v = 20 * Math.log10(m + 1e-12);
      db[f * SPEC_BINS + b] = v;
      if (v > max) max = v;
    }
  }
  const data = new Uint8Array(frames * SPEC_BINS);
  for (let i = 0; i < db.length; i++) {
    const rel = Math.max(SPEC_FLOOR_DB, db[i] - max);
    data[i] = Math.round(((rel - SPEC_FLOOR_DB) / -SPEC_FLOOR_DB) * 255);
  }
  return { data, frames, bins: SPEC_BINS, hop: hop / sampleRate, sampleRate };
}
