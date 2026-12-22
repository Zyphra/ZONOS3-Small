/** Spectrograms computed in a worker, cached per key (clip id) in an LRU of 20. */
import { computeSpectrogram, type Spectrogram } from './spectrogram';

const LRU_SIZE = 20;
const cache = new Map<string, Promise<Spectrogram>>();
let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (s: Spectrogram) => void>();

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!worker) {
    worker = new Worker(new URL('./spectrogram.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; spec: Spectrogram }>) => {
      pending.get(e.data.id)?.(e.data.spec);
      pending.delete(e.data.id);
    };
  }
  return worker;
}

export function spectrogramFor(key: string, pcm: Float32Array, sampleRate: number): Promise<Spectrogram> {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const w = getWorker();
  let p: Promise<Spectrogram>;
  if (w) {
    const { promise, resolve } = Promise.withResolvers<Spectrogram>();
    const id = nextId++;
    pending.set(id, resolve);
    w.postMessage({ id, pcm: pcm.slice(), sampleRate });
    p = promise;
  } else p = Promise.resolve(computeSpectrogram(pcm, sampleRate));
  cache.set(key, p);
  while (cache.size > LRU_SIZE) cache.delete(cache.keys().next().value as string);
  return p;
}
