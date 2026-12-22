/** Resamples through OfflineAudioContext (the browser's band-limited resampler). */
export async function toRate(pcm: Float32Array, from: number, to: number): Promise<Float32Array> {
  if (from === to) return pcm;
  const length = Math.round((pcm.length * to) / from);
  if (!pcm.length || !length) return new Float32Array(length);
  const ctx = new OfflineAudioContext(1, length, to);
  const buffer = ctx.createBuffer(1, pcm.length, from);
  buffer.copyToChannel(pcm as Float32Array<ArrayBuffer>, 0);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return out.getChannelData(0);
}

/** Linear-interpolation resampling: synchronous, for tests and short mixes. */
export function linear(pcm: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return pcm;
  const out = new Float32Array(Math.round((pcm.length * to) / from));
  const k = from / to;
  for (let i = 0; i < out.length; i++) {
    const x = i * k;
    const j = Math.floor(x);
    const f = x - j;
    out[i] = (pcm[j] ?? 0) * (1 - f) + (pcm[j + 1] ?? 0) * f;
  }
  return out;
}
