import { describe, expect, it } from 'vitest';
import type { ClipMeta, Provenance } from '../../lib/store/types';
import { remixIntent } from './remix';

function clip(provenance: Provenance, sources: string[] = []): ClipMeta {
  return {
    id: 'c1',
    name: 'Clip',
    kind: 'speech',
    created: 0,
    duration: 1,
    sampleRate: 44100,
    mime: 'audio/wav',
    peaks: [],
    provenance,
    sources,
    notes: [],
    speakerNames: {},
  };
}

describe('remixIntent', () => {
  it('rebuilds a speech request: voices in order, instructions, pauses, locked seed, one variation', () => {
    const r = remixIntent(
      clip({
        route: '/v1/audio/speech',
        seed: 5512,
        params: {
          input: 'Hello [pause:0.5] there.',
          ref_audio: { clipId: 'src', start: 1, end: 4 },
          references: [{ voice: 'callum' }, { audio: { clipId: 'other' }, text: 'Hi' }],
          instructions: 'A warm narrator',
          pauses: true,
          temperature: 0.6,
          top_p: 0.6,
          max_new_tokens: 150,
        },
      }),
    );
    expect(r).toEqual({
      to: 'speak',
      intent: {
        script: 'Hello [pause:0.5] there.',
        voiceRefs: [
          { kind: 'clip', clipId: 'src', start: 1, end: 4 },
          { kind: 'registered', name: 'callum' },
          { kind: 'clip', clipId: 'other' },
        ],
        instructions: 'A warm narrator',
        pauses: true,
        variation: 'steady',
        sampling: {},
        seed: 5512,
        variations: 1,
        maxSeconds: 10,
      },
    });
  });

  it('keeps a registered voice and non-preset sampling as Custom; nothing sent is Default voice and Balanced', () => {
    const custom = remixIntent(clip({ route: '/v1/audio/speech', params: { input: 'x', voice: 'harper', temperature: 0.7, seed: 3 } }));
    expect(custom?.intent).toMatchObject({ voiceRefs: [{ kind: 'registered', name: 'harper' }], variation: 'custom', sampling: { temperature: 0.7 }, seed: 3 });
    const plain = remixIntent(clip({ route: '/v1/audio/speech', params: { input: 'x' } }));
    expect(plain?.intent).toMatchObject({ voiceRefs: [{ kind: 'default' }], variation: 'balanced', pauses: false, maxSeconds: null });
  });

  it('opens Sound Generate and Continue, and nothing for other routes', () => {
    expect(remixIntent(clip({ route: '/v1/audio/generations', seed: 9, params: { prompt: 'Rain', max_seconds: 8, top_k: 40 } }))).toEqual({
      to: 'sound',
      intent: { tab: 'generate', prompt: 'Rain', maxSeconds: 8, seed: 9, sampling: { top_k: 40 } },
    });
    expect(remixIntent(clip({ route: '/v1/audio/generations', params: { prompt: 'Rain\nDuration: 4 s.', max_seconds: 7 } }))?.intent).toMatchObject({
      prompt: 'Rain',
      maxSeconds: 4,
    });
    expect(remixIntent(clip({ route: '/v1/audio/continuations', seed: 2, params: { max_seconds: 4 } }, ['root', 'ext']))?.intent).toEqual({
      tab: 'continue',
      sourceClipId: 'root',
      maxSeconds: 4,
      seed: 2,
      sampling: {},
    });
    expect(remixIntent(clip({ route: '/v1/audio/translations', params: {} }))).toBeNull();
  });
});
