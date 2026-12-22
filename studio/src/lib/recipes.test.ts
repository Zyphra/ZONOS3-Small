import { describe, expect, test, vi } from 'vitest';
import { wavBlob } from './audio/wav';
import { translateClip } from './flows/notes';
import { speakText } from './flows/speak';
import { runInstrument } from './instruments';
import { chainOf, listRecipes, runRecipe, saveRecipe } from './recipes';
import { addNote, createClip, getClipMeta } from './store/clips.svelte';
import type * as Notes from './flows/notes';
import type * as Speak from './flows/speak';

vi.mock('./flows/notes', async (importOriginal) => ({
  ...(await importOriginal<typeof Notes>()),
  translateClip: vi.fn(),
}));
vi.mock('./flows/speak', async (importOriginal) => ({
  ...(await importOriginal<typeof Speak>()),
  speakText: vi.fn(),
}));

const pcm = new Float32Array(4410).fill(0.1);
const upload = (name: string) => createClip({ kind: 'upload', name, blob: wavBlob(pcm, 44100), pcm, sr: 44100, provenance: { route: 'upload', params: {} } });

vi.mocked(translateClip).mockImplementation((clipId, language, _region, _signal, record) =>
  addNote(clipId, { kind: 'translation', text: 'Bonjour à tous.', params: { language, instrument: record } }),
);
vi.mocked(speakText).mockImplementation((text, opts) =>
  createClip({
    kind: 'speech',
    name: opts.name,
    blob: wavBlob(pcm, 44100),
    pcm,
    sr: 44100,
    provenance: { route: '/v1/audio/speech', params: { input: text }, instrument: opts.record },
    sources: opts.sources,
  }),
);

describe('recipes', () => {
  test('translate-voice: chain, save with a root ref, run on another clip', async () => {
    const root = await upload('Team sync');
    const res = await runInstrument('speak-translation', { kind: 'clip', clipId: root.id }, { language: 'French' });
    if (res.kind !== 'clip') throw new Error('expected a clip');
    const final = getClipMeta(res.clipId)!;
    expect(final.name).toBe('Team sync · French');
    expect(final.sources).toEqual([root.id]);
    expect(final.provenance.recipe?.id).toBe('translate-voice');
    expect(final.provenance.recipe?.options).toEqual({ language: 'French', voice: { kind: 'clip', clipId: root.id } });

    const chain = await chainOf(final.id);
    expect(chain.root).toEqual({ kind: 'clip', clipId: root.id });
    expect(chain.steps).toEqual([
      { instrument: 'translate', input: 'root', options: { language: 'French' } },
      { instrument: 'speak-in', input: 'previous', options: { voice: { kind: 'clip', clipId: root.id } } },
    ]);

    const saved = await saveRecipe('Say it in French', final.id);
    expect(saved.steps[1].options).toEqual({ voice: { kind: 'clip', clipId: { $ref: 'root' } } });
    expect((await listRecipes()).map((r) => r.id)).toContain(saved.id);

    const other = await upload('Standup');
    vi.mocked(translateClip).mockClear();
    vi.mocked(speakText).mockClear();
    const out = await runRecipe(saved, other.id);
    expect(vi.mocked(translateClip)).toHaveBeenCalledWith(other.id, 'French', undefined, expect.any(AbortSignal), expect.anything());
    expect(vi.mocked(speakText).mock.calls[0][1].voiceRefs).toEqual([{ kind: 'clip', clipId: other.id }]);
    const last = out[out.length - 1];
    expect(last.kind).toBe('clip');
    if (last.kind === 'clip') expect(getClipMeta(last.clipId)?.name).toBe('Standup · French');
  });

  test('asked options are asked again, prefilled with the stored value', async () => {
    const root = await upload('Interview');
    const ask = vi.fn(async (_step: unknown, _i: number, prefill: Record<string, unknown>) => (prefill.language ? { language: 'German' } : {}));
    const recipe = (await listRecipes()).find((r) => r.id === 'translate-voice')!;
    await runRecipe(recipe, root.id, {}, undefined, { ask });
    expect(ask.mock.calls[0][2]).toEqual({ language: 'French' });
    expect(ask.mock.calls[1][2]).toEqual({ voice: { kind: 'clip', clipId: root.id } });
    expect(vi.mocked(translateClip)).toHaveBeenLastCalledWith(root.id, 'German', undefined, expect.any(AbortSignal), expect.anything());
  });
});
