import { beforeEach, describe, expect, test, vi } from 'vitest';
import { wavBlob } from './audio/wav';
import { dropToDialogueRows, dropToScript, dropToTextEditor } from './drops';
import { transcribeClip } from './flows/notes';
import { createClip } from './store/clips.svelte';
import type { Note } from './store/types';
import type * as Notes from './flows/notes';

vi.mock('./flows/notes', async (importOriginal) => ({
  ...(await importOriginal<typeof Notes>()),
  transcribeClip: vi.fn(),
}));

const transcribeMock = vi.mocked(transcribeClip);

function note(text: string): Note {
  return { id: 'n1', kind: 'transcript', text, params: {}, created: Date.now() };
}

async function upload() {
  const pcm = new Float32Array(4410).fill(0.1);
  return createClip({ kind: 'upload', blob: wavBlob(pcm, 44100), pcm, sr: 44100, provenance: { route: 'upload', params: {} } });
}

beforeEach(() => transcribeMock.mockReset());

describe('drop matrix', () => {
  test('a clip on the Speak script is transcribed with pause marks and without speaker labels', async () => {
    transcribeMock.mockResolvedValue(note('[speaker:1]Okay, we leave at seven. [pause:0.5] I know.'));
    const c = await upload();
    const out = await dropToScript({ kind: 'clip', clipId: c.id });
    expect(transcribeMock).toHaveBeenCalledWith(c.id, expect.objectContaining({ speakerLabels: false, pauses: true }), undefined, expect.any(AbortSignal));
    expect(out).toEqual({ text: 'Okay, we leave at seven. [pause:0.5] I know.', pauses: true });
  });

  test('text on the script is inserted as is', async () => {
    expect(await dropToScript({ kind: 'text', text: 'Hello there.' })).toEqual({ text: 'Hello there.', pauses: false });
    expect(transcribeMock).not.toHaveBeenCalled();
  });

  test('Dialogue lines: one row per speaker segment, or per sentence for plain text', async () => {
    transcribeMock.mockResolvedValue(note('[speaker:1]Hi there. [speaker:2]Hello. Fine.'));
    const c = await upload();
    expect(await dropToDialogueRows({ kind: 'clip', clipId: c.id })).toEqual([
      { name: 'Speaker 1', text: 'Hi there.' },
      { name: 'Speaker 2', text: 'Hello. Fine.' },
    ]);
    expect(transcribeMock).toHaveBeenCalledWith(c.id, expect.objectContaining({ speakerLabels: true, pauses: false }), undefined, expect.any(AbortSignal));
    expect(await dropToDialogueRows({ kind: 'text', text: 'Ana: Hi.\nBo: Yo.' })).toEqual([
      { name: 'Ana', text: 'Hi.' },
      { name: 'Bo', text: 'Yo.' },
    ]);
    expect(await dropToDialogueRows({ kind: 'text', text: 'One fish. Two fish.' })).toEqual([
      { name: 'Speaker 1', text: 'One fish.' },
      { name: 'Speaker 1', text: 'Two fish.' },
    ]);
  });

  test('the Text editor gets an unlabelled transcript', async () => {
    transcribeMock.mockResolvedValue(note('Hello there.'));
    const c = await upload();
    expect(await dropToTextEditor({ kind: 'clip', clipId: c.id })).toBe('Hello there.');
    expect(transcribeMock).toHaveBeenCalledWith(c.id, expect.objectContaining({ speakerLabels: false, pauses: false }), undefined, expect.any(AbortSignal));
  });
});
