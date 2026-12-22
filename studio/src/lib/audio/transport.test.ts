import { expect, test, vi } from 'vitest';
import type { FakeAudioContext } from '../../test/setup';
import { getContext } from './context';
import { now, onStop, streamStart, type StopEvent } from './transport.svelte';

test('a new stream replaces the old one; the old handle can no longer play or stop it; natural end reports ended', () => {
  const c = getContext() as unknown as FakeAudioContext;
  const sources: { onended: null | (() => void) }[] = [];
  const orig = c.createBufferSource.bind(c);
  vi.spyOn(c, 'createBufferSource').mockImplementation(() => {
    const s = orig();
    sources.push(s);
    return s;
  });
  const events: StopEvent[] = [];
  const off = onStop((e) => events.push(e));

  const a = streamStart('Take A');
  a.push(new Float32Array(4410));
  const b = streamStart('Take B');
  expect(events).toEqual([{ reason: 'stopped', source: a.id, clipId: null }]);
  expect(now.label).toBe('Take B');

  const scheduled = sources.length;
  a.push(new Float32Array(4410));
  a.stop();
  expect(sources.length).toBe(scheduled);
  expect(now.playing).toBe(true);
  expect(events).toHaveLength(1);

  b.push(new Float32Array(4410));
  b.setClipId('clip-b');
  b.end();
  expect(now.streaming).toBe(false);
  for (const s of sources.slice(scheduled)) s.onended?.();
  expect(events.at(-1)).toEqual({ reason: 'ended', source: b.id, clipId: 'clip-b' });
  expect(now.playing).toBe(false);
  off();
});
