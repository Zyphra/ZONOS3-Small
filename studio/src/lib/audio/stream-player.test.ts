import { describe, expect, test, vi } from 'vitest';
import type { FakeAudioContext } from '../../test/setup';
import { getContext } from './context';
import { StreamPlayer } from './stream-player';

const SR = 44100;
const ctx = () => getContext() as unknown as FakeAudioContext;
const chunk = (sec: number) => new Float32Array(Math.round(sec * SR));

describe('StreamPlayer', () => {
  test('schedules blocks of at least 100 ms, never closer than 50 ms ahead, back to back', async () => {
    const c = ctx();
    c.started = [];
    c.currentTime = 1;
    const p = new StreamPlayer(SR);
    await p.begin();
    p.push(chunk(0.04));
    p.push(chunk(0.04));
    expect(c.started).toHaveLength(0);
    p.push(chunk(0.04));
    expect(c.started).toHaveLength(1);
    expect(c.started[0].duration).toBeGreaterThanOrEqual(0.1);
    expect(c.started[0].at).toBeCloseTo(1.05, 6);
    p.push(chunk(0.1));
    expect(c.started[1].at).toBeCloseTo(c.started[0].at + c.started[0].duration, 6);
    p.stop();
  });

  test('an underrun delays the playhead by the gap', async () => {
    const c = ctx();
    c.started = [];
    c.currentTime = 0;
    const p = new StreamPlayer(SR);
    await p.begin();
    p.push(chunk(0.1)); // 0.05 → 0.15
    c.currentTime = 0.1;
    expect(p.position()).toBeCloseTo(0.05, 6);
    c.currentTime = 0.5; // the stream stalled past the end of what was queued
    p.push(chunk(0.1)); // starts at 0.55, 0.4 s late
    expect(c.started[1].at).toBeCloseTo(0.55, 6);
    c.currentTime = 0.6;
    // 0.1 s of the first block plus 0.05 s into the second.
    expect(p.position()).toBeCloseTo(0.15, 6);
    p.stop();
  });

  test('onEnded fires once the last block ends after end(), and never after stop()', async () => {
    const c = ctx();
    const sources: { onended: null | (() => void) }[] = [];
    const orig = c.createBufferSource.bind(c);
    const spy = vi.spyOn(c, 'createBufferSource').mockImplementation(() => {
      const s = orig();
      sources.push(s);
      return s;
    });
    const p = new StreamPlayer(SR);
    const ended = vi.fn();
    p.onEnded = ended;
    await p.begin();
    p.push(chunk(0.1));
    p.push(chunk(0.1));
    p.end();
    sources[0].onended?.();
    expect(ended).not.toHaveBeenCalled();
    sources[1].onended?.();
    expect(ended).toHaveBeenCalledTimes(1);

    await p.begin();
    p.push(chunk(0.1));
    p.end();
    p.stop();
    sources[2].onended?.();
    expect(ended).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });
});
