import { describe, expect, it } from 'vitest';
import { S16Decoder, b64ToBytes } from './pcm';

const s16 = (...v: number[]) => {
  const b = new Uint8Array(v.length * 2);
  const dv = new DataView(b.buffer);
  v.forEach((x, i) => dv.setInt16(i * 2, x, true));
  return b;
};

describe('S16Decoder', () => {
  it('decodes little-endian samples to [-1, 1)', () => {
    expect(Array.from(new S16Decoder().push(s16(0, 16384, -32768, 32767)))).toEqual([0, 0.5, -1, 32767 / 32768]);
  });

  it('carries an odd byte across pushes', () => {
    const bytes = s16(1000, -2000, 3000);
    const dec = new S16Decoder();
    const a = dec.push(bytes.subarray(0, 3));
    const b = dec.push(bytes.subarray(3, 4));
    const c = dec.push(bytes.subarray(4, 5));
    const d = dec.push(bytes.subarray(5));
    expect([a.length, b.length, c.length, d.length]).toEqual([1, 1, 0, 1]);
    expect([...a, ...b, ...d].map((x) => Math.round(x * 32768))).toEqual([1000, -2000, 3000]);
  });

  it('decodes a view with a non-zero byte offset', () => {
    const buf = new Uint8Array(7);
    buf.set(s16(-1234, 4321), 3);
    expect(Array.from(new S16Decoder().push(buf.subarray(3))).map((x) => x * 32768)).toEqual([-1234, 4321]);
  });
});

describe('b64ToBytes', () => {
  it('decodes base64', () => {
    expect(Array.from(b64ToBytes(btoa(String.fromCharCode(0, 255, 7))))).toEqual([0, 255, 7]);
  });
});
