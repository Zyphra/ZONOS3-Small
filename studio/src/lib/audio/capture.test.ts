import { expect, test } from 'vitest';
import { Ring } from './capture';

const seq = (from: number, n: number) => Float32Array.from({ length: n }, (_, i) => from + i);

test('Ring returns samples by absolute index across the wrap, and drops what was overwritten', () => {
  const r = new Ring(10);
  r.write(seq(0, 7));
  r.write(seq(7, 6)); // wraps: holds 3…12
  expect(r.total).toBe(13);
  expect([...r.slice(5, 11)]).toEqual([5, 6, 7, 8, 9, 10]);
  expect([...r.slice(0)]).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  r.write(seq(13, 25)); // longer than the ring
  expect(r.total).toBe(38);
  expect([...r.slice(30)]).toEqual([30, 31, 32, 33, 34, 35, 36, 37]);
  expect(r.slice(40)).toHaveLength(0);
});
