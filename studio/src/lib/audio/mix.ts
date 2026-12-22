import { download } from './files';
import { linear } from './resample';
import { wavBytes } from './wav';

export interface Pcm {
  pcm: Float32Array;
  sr: number;
}

/** Clips end to end with `gapSec` seconds of silence between them, at the first clip's rate. */
export function sequence(clips: Pcm[], gapSec: number): Pcm {
  const sr = clips[0]?.sr ?? 44100;
  const parts = clips.map((c) => linear(c.pcm, c.sr, sr));
  const silence = Math.round(gapSec * sr);
  const total = parts.reduce((n, p) => n + p.length, 0) + silence * Math.max(0, parts.length - 1);
  const pcm = new Float32Array(total);
  let o = 0;
  parts.forEach((p, i) => {
    pcm.set(p, o);
    o += p.length + (i < parts.length - 1 ? silence : 0);
  });
  return { pcm, sr };
}

/** Same-rate chunks joined into one buffer. */
export function concat(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export function exportWav(pcm: Float32Array, sr: number, name: string) {
  download(wavBytes(pcm, sr), name.endsWith('.wav') ? name : `${name}.wav`);
}
