/** `n` max-abs values in [0, 1], one per equal slice of `pcm` (empty for empty audio). */
export function peaks(pcm: Float32Array, n = 200): number[] {
  if (!pcm.length) return [];
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * pcm.length) / n);
    const b = Math.max(a + 1, Math.floor(((i + 1) * pcm.length) / n));
    let m = 0;
    for (let j = a; j < b && j < pcm.length; j++) {
      const v = Math.abs(pcm[j]);
      if (v > m) m = v;
    }
    out[i] = Math.min(1, m);
  }
  return out;
}
