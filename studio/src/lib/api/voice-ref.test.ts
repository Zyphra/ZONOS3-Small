import { expect, test } from 'vitest';
import { wavBlob } from '../audio/wav';
import { addNote, createClip } from '../store/clips.svelte';
import { voiceFields, voiceLabel } from './voice-ref';

async function clip(seconds: number, sr = 48000) {
  const pcm = new Float32Array(seconds * sr).fill(0.1);
  return createClip({ kind: 'upload', name: 'Ana', blob: wavBlob(pcm, sr), provenance: { route: 'upload', params: {} } });
}

test('first ref → voice or ref_audio + ref_text, the rest → references in order, Default sends nothing', async () => {
  expect(await voiceFields([{ kind: 'default' }])).toEqual({});
  const c = await clip(2);
  await addNote(c.id, { kind: 'transcript', text: '[speaker:1]Hello there.[speaker:2] Hi.', params: {} });

  const reg = await voiceFields([{ kind: 'registered', name: 'harper' }, { kind: 'clip', clipId: c.id }, { kind: 'registered', name: 'callum' }]);
  expect(reg.voice).toBe('harper');
  expect(reg.ref_audio).toBeUndefined();
  expect(reg.references).toHaveLength(2);
  expect(reg.references?.[0]).toEqual({ audio: expect.stringMatching(/^data:audio\/wav;base64,/), text: 'Hello there. Hi.' });
  expect(reg.references?.[1]).toEqual({ voice: 'callum' });

  const fromClip = await voiceFields([{ kind: 'clip', clipId: c.id }, { kind: 'registered', name: 'harper' }]);
  expect(fromClip.voice).toBeUndefined();
  expect(fromClip.ref_audio).toMatch(/^data:audio\/wav;base64,/);
  expect(fromClip.ref_text).toBe('Hello there. Hi.');
  expect(fromClip.references).toEqual([{ voice: 'harper' }]);

  expect(voiceLabel({ kind: 'registered', name: 'harper' })).toBe('Harper');
  expect(voiceLabel({ kind: 'clip', clipId: c.id })).toBe('Ana');
});

test('a clip voice sends its first 30 s at 44.1 kHz, without the whole-clip transcript', async () => {
  const c = await clip(40);
  await addNote(c.id, { kind: 'transcript', text: 'Forty seconds of words.', params: {} });
  const f = await voiceFields([{ kind: 'clip', clipId: c.id }]);
  expect(f.ref_text).toBeUndefined();
  const bytes = Uint8Array.from(atob(f.ref_audio!.split(',')[1]), (ch) => ch.charCodeAt(0));
  const dv = new DataView(bytes.buffer);
  expect(dv.getUint32(24, true)).toBe(44100);
  expect(dv.getUint32(40, true) / 2 / 44100).toBeCloseTo(30, 2);
});
