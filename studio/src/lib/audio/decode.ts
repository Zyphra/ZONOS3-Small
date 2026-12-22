import { getContext } from './context';
import type { Pcm } from './mix';
import { isWav, parseWav } from './wav';

const LIMIT = 20;
const cache = new Map<string, Promise<Pcm>>();

function remember(key: string, value: Promise<Pcm>) {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > LIMIT) cache.delete(cache.keys().next().value as string);
}

async function decode(blob: Blob): Promise<Pcm> {
  const buf = await blob.arrayBuffer();
  // WAV (everything the studio generates) parses at its own rate without a round trip through the context.
  if (isWav(new Uint8Array(buf, 0, Math.min(12, buf.byteLength)))) {
    try {
      return parseWav(buf);
    } catch {
      // Compressed or unusual WAV: let the browser decode it.
    }
  }
  const audio = await getContext().decodeAudioData(buf);
  const pcm = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const ch = audio.getChannelData(c);
    for (let i = 0; i < pcm.length; i++) pcm[i] += ch[i];
  }
  if (audio.numberOfChannels > 1) for (let i = 0; i < pcm.length; i++) pcm[i] /= audio.numberOfChannels;
  return { pcm, sr: audio.sampleRate };
}

/** Mono PCM of an audio blob. With `cacheKey` (a clip id) the result is kept in an LRU of the 20 latest. */
export function decodeBlob(blob: Blob, cacheKey?: string): Promise<Pcm> {
  if (cacheKey === undefined) return decode(blob);
  const hit = cache.get(cacheKey);
  if (hit) {
    remember(cacheKey, hit);
    return hit;
  }
  const p = decode(blob);
  remember(cacheKey, p);
  p.catch(() => {
    if (cache.get(cacheKey) === p) cache.delete(cacheKey);
  });
  return p;
}

/** Seeds the cache with audio already in hand (a clip just generated). */
export function primeDecoded(cacheKey: string, value: Pcm): void {
  remember(cacheKey, Promise.resolve(value));
}

export function forgetDecoded(cacheKey: string): void {
  cache.delete(cacheKey);
}
