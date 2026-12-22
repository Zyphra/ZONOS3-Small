/// <reference lib="webworker" />
import { computeSpectrogram } from './spectrogram';

export interface SpectrogramRequest {
  id: number;
  pcm: Float32Array;
  sampleRate: number;
}

self.onmessage = (e: MessageEvent<SpectrogramRequest>) => {
  const { id, pcm, sampleRate } = e.data;
  const spec = computeSpectrogram(pcm, sampleRate);
  (self as unknown as Worker).postMessage({ id, spec }, [spec.data.buffer]);
};
