import { expect, test } from 'vitest';
import { isWav, parseWav, wavBytes } from './wav';

test('a 16-bit WAV round-trips its rate and samples within one quantization step', () => {
  const pcm = Float32Array.from({ length: 1000 }, (_, i) => Math.sin(i / 7) * 0.8);
  pcm[3] = 1.5; // clipped
  pcm[4] = Number.NaN; // written as 0
  const bytes = wavBytes(pcm, 16000);
  expect(isWav(bytes)).toBe(true);
  const back = parseWav(bytes.buffer);
  expect(back.sr).toBe(16000);
  expect(back.pcm).toHaveLength(1000);
  expect(back.pcm[3]).toBeCloseTo(32767 / 32768, 6);
  expect(back.pcm[4]).toBe(0);
  for (let i = 5; i < pcm.length; i++) expect(Math.abs(back.pcm[i] - pcm[i])).toBeLessThan(1 / 16384);
});
