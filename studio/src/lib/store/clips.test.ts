import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiError } from '../api/client';
import { parseWav, wavBlob } from '../audio/wav';
import { addNote, clipAudio, clips, createClip, loadClips, newestNote, restore, softDelete, TOO_LONG } from './clips.svelte';
import * as db from './db';

const tone = (seconds: number, sr: number) => Float32Array.from({ length: Math.round(seconds * sr) }, (_, i) => Math.sin(i / 10) * 0.5);

afterEach(() => vi.useRealTimers());

describe('clips', () => {
  test('create, list newest first, and delete after the Undo window', async () => {
    const a = await createClip({ kind: 'speech', blob: wavBlob(tone(1, 44100), 44100), provenance: { route: '/v1/audio/speech', params: { input: '[pause:0.5] Okay, here is the plan: we leave at seven sharp tomorrow.' } } });
    const b = await createClip({ kind: 'recording', blob: wavBlob(tone(0.5, 16000), 16000), provenance: { route: 'mic', params: {} } });
    expect(a.name).toBe('Okay, here is the plan: we leave at seve…');
    expect(b.name).toMatch(/^Recording \d\d:\d\d$/);
    expect(a.duration).toBeCloseTo(1, 3);
    expect(a.peaks).toHaveLength(200);
    expect(Math.max(...a.peaks)).toBeCloseTo(0.5, 2);

    await loadClips();
    expect(clips.list.map((c) => c.id)).toEqual([b.id, a.id]);
    expect((await db.listClips()).map((c) => c.id)).toEqual([b.id, a.id]);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    softDelete(a.id);
    expect(clips.list.map((c) => c.id)).toEqual([b.id]);
    restore(a.id);
    expect(clips.list.map((c) => c.id)).toEqual([b.id, a.id]);
    softDelete(a.id);
    await vi.advanceTimersByTimeAsync(8000);
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await db.getClip(a.id)).toBeUndefined());
    expect(await db.getAudio(a.id)).toBeUndefined();
    expect(await db.getClip(b.id)).toBeDefined();
  });

  test('notes persist and the newest of a kind wins', async () => {
    const c = await createClip({ kind: 'upload', blob: wavBlob(tone(0.2, 16000), 16000), provenance: { route: 'upload', params: {} } });
    await addNote(c.id, { kind: 'transcript', text: 'old', params: {} });
    await addNote(c.id, { kind: 'transcript', text: 'new', params: {} });
    const stored = await db.getClip(c.id);
    expect(stored?.notes.map((n) => n.text)).toEqual(['old', 'new']);
    expect(newestNote(stored!, 'transcript')?.text).toBe('new');
  });

  test('analysis audio is a 16 kHz WAV of the region; reference audio is 44.1 kHz', async () => {
    const c = await createClip({ kind: 'upload', blob: wavBlob(tone(2, 48000), 48000), provenance: { route: 'upload', params: {} } });
    const analysis = parseWav(await (await clipAudio(c.id, 'analysis', { start: 0.5, end: 1.5 })).arrayBuffer());
    expect(analysis.sr).toBe(16000);
    expect(analysis.pcm.length).toBe(16000);
    const ref = await clipAudio(c.id, 'reference');
    expect(ref.type).toBe('audio/wav');
    const r = parseWav(await ref.arrayBuffer());
    expect(r.sr).toBe(44100);
    expect(r.pcm.length).toBe(88200);

    const low = await createClip({ kind: 'turn', blob: wavBlob(tone(1, 16000), 16000), provenance: { route: 'mic', params: {} } });
    expect(parseWav(await (await clipAudio(low.id, 'reference')).arrayBuffer()).sr).toBe(16000);
  });

  test('analysis of a clip over the request limit is refused with the trim message', async () => {
    const sr = 8000;
    // 14 minutes: a 16 kHz WAV of it is over 24 MiB.
    const c = await createClip({ kind: 'upload', blob: new Blob([new Uint8Array(8)], { type: 'audio/webm' }), mime: 'audio/webm', pcm: new Float32Array(14 * 60 * sr), sr, provenance: { route: 'upload', params: {} } });
    const err = await clipAudio(c.id, 'analysis').catch((e: unknown) => e);
    if (!(err instanceof ApiError)) throw new Error('expected an ApiError');
    expect(err.message).toBe(TOO_LONG);
  });
});
