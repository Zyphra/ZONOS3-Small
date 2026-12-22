import { IDBFactory } from 'fake-indexeddb';
import { expect, test } from 'vitest';
import { wavBlob } from '../audio/wav';
import { clips, createClip } from './clips.svelte';
import * as db from './db';
import { createDoc } from './docs.svelte';
import { exportLibrary, importLibrary } from './zip';

async function freshDb() {
  await db.closeDb();
  globalThis.indexedDB = new IDBFactory();
}

test('export → import into a fresh library restores clips, audio bytes, docs and kv; a second import skips', async () => {
  await freshDb();
  const speech = await createClip({ kind: 'speech', blob: wavBlob(new Float32Array(441).fill(0.25), 44100), provenance: { route: '/v1/audio/speech', params: { input: 'Hi.' } } });
  const upload = await createClip({ kind: 'upload', blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }), pcm: new Float32Array(16000), sr: 16000, provenance: { route: 'upload', params: {} } });
  const docId = await createDoc('text', 'Lighthouse', { text: 'The keeper' });
  await db.kvSet('voice:ana_test', { hue: 2 });
  const originalBytes = new Uint8Array(await (await db.getAudio(speech.id))!.arrayBuffer());

  const zip = await exportLibrary();
  await freshDb();
  clips.list = [];
  expect(await importLibrary(zip)).toEqual({ clips: 2, docs: 1, skipped: 0 });

  expect(clips.list.map((c) => c.id).sort()).toEqual([speech.id, upload.id].sort());
  expect(new Uint8Array(await (await db.getAudio(speech.id))!.arrayBuffer())).toEqual(originalBytes);
  const webm = await db.getAudio(upload.id);
  expect(webm?.type).toBe('audio/webm');
  expect(new Uint8Array(await webm!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
  expect((await db.getDoc(docId))?.title).toBe('Lighthouse');
  expect(await db.kvGet('voice:ana_test')).toEqual({ hue: 2 });

  expect(await importLibrary(zip)).toEqual({ clips: 0, docs: 0, skipped: 3 });
});

test('exporting selected clips leaves out the others, docs and kv', async () => {
  await freshDb();
  const keep = await createClip({ kind: 'speech', blob: wavBlob(new Float32Array(100), 44100), provenance: { route: 'x', params: {} } });
  await createClip({ kind: 'speech', blob: wavBlob(new Float32Array(100), 44100), provenance: { route: 'x', params: {} } });
  await createDoc('text', 'T', {});
  const zip = await exportLibrary([keep.id]);
  await freshDb();
  expect(await importLibrary(zip)).toEqual({ clips: 1, docs: 0, skipped: 0 });
  expect(clips.list.map((c) => c.id)).toEqual([keep.id]);
});
