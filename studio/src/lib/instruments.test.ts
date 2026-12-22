import { describe, expect, test } from 'vitest';
import { wavBlob } from './audio/wav';
import { instrumentsFor } from './instruments';
import { createClip, addNote } from './store/clips.svelte';
import { thenFor, thenLabel } from './then';

const tone = (s: number, sr = 44100) => Float32Array.from({ length: Math.round(s * sr) }, (_, i) => Math.sin(i / 9) * 0.3);

async function clip(kind: 'speech' | 'sound' | 'upload') {
  const pcm = tone(0.3);
  return createClip({ kind, blob: wavBlob(pcm, 44100), pcm, sr: 44100, provenance: { route: 'test', params: {} } });
}

describe('instrument registry', () => {
  test('clip instruments come in registry order', () => {
    expect(instrumentsFor('clip').map((i) => i.id)).toEqual([
      'transcribe',
      'translate',
      'describe',
      'ask',
      'speak-translation',
      'continue',
      'sound-like',
      'match-delivery',
      'use-as-voice',
      'make-voice',
      'respeak',
    ]);
  });

  test('speak-original is offered only for text with a source clip', () => {
    const plain = instrumentsFor('text', { kind: 'text', text: 'Hello' }).map((i) => i.id);
    expect(plain).toEqual(['speak', 'speak-in', 'open-in-speak', 'sound-prompt', 'write-on', 'to-dialogue', 'copy']);
    const sourced = instrumentsFor('text', { kind: 'text', text: 'Hello', source: { clipId: 'c1' } }).map((i) => i.id);
    expect(sourced).toEqual(['speak', 'speak-in', 'speak-original', 'open-in-speak', 'sound-prompt', 'write-on', 'to-dialogue', 'copy']);
  });
});

describe('Then… strip', () => {
  test('a speech clip and a translation note', async () => {
    const speech = await clip('speech');
    expect(thenFor({ kind: 'clip', clipId: speech.id })).toEqual(['speak-translation', 'continue', 'make-voice', 'transcribe']);
    const note = await addNote(speech.id, { kind: 'translation', text: 'Bonjour', params: { language: 'French' } });
    expect(thenFor({ kind: 'text', text: note.text, source: { clipId: speech.id, noteId: note.id } })).toEqual(['speak-original', 'speak-in', 'copy']);
  });

  test('sound results read "More like this"; a transcript without a clip drops Re-speak', async () => {
    const sound = await clip('sound');
    const m = { kind: 'clip', clipId: sound.id } as const;
    expect(thenFor(m)).toEqual(['continue', 'describe', 'sound-like']);
    expect(thenLabel('sound-like', 'Sound like this', m)).toBe('More like this');
    expect(thenFor({ kind: 'text', text: 'Hi' }, 'transcript')).toEqual(['speak-in', 'to-dialogue', 'copy']);
  });
});
