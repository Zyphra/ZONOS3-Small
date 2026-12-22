import { flushSync } from 'svelte';
import { afterEach, expect, test, vi } from 'vitest';
import * as db from './db';
import { useDoc } from './docs.svelte';

afterEach(() => vi.useRealTimers());

test('useDoc creates the first doc of a kind, then saves 500 ms after the last change', async () => {
  const h = useDoc<{ text: string }>('text', null, () => ({ title: 'Untitled', data: { text: '' } }));
  await vi.waitFor(() => expect(h.loaded).toBe(true));
  const id = h.doc!.id;
  expect((await db.getDoc(id))?.title).toBe('Untitled');

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  h.doc!.data.text = 'The keeper';
  flushSync();
  await vi.advanceTimersByTimeAsync(300);
  h.doc!.data.text = 'The keeper had not';
  flushSync();
  await vi.advanceTimersByTimeAsync(300);
  expect((await db.getDoc<{ text: string }>(id))?.data.text).toBe('');
  await vi.advanceTimersByTimeAsync(200);
  vi.useRealTimers();
  await vi.waitFor(async () => expect((await db.getDoc<{ text: string }>(id))?.data.text).toBe('The keeper had not'));

  // Opening again without an id returns the same (most recent) doc rather than creating another.
  const again = useDoc<{ text: string }>('text', null, () => ({ title: 'Other', data: { text: '' } }));
  await vi.waitFor(() => expect(again.loaded).toBe(true));
  expect(again.doc?.id).toBe(id);
  await h.destroy();
  await again.destroy();
});
