import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { DialogueDoc, DialogueLine } from '../dialogue';
import { FLOW_NEEDS_VOICES, historyFor, renderLines } from './dialogue';

const streamAudio = vi.fn();
vi.mock('../api/audio', () => ({ streamAudio: (...a: unknown[]) => streamAudio(...a) }));

const durations = new Map<string, number>();
let nextClip = 0;
vi.mock('../store/clips.svelte', () => ({
  getClipMeta: (id: string) => (durations.has(id) ? { id, name: id, duration: durations.get(id), provenance: { params: {} } } : undefined),
  clipAudio: async (id: string) => new Blob([`wav-${id}`], { type: 'audio/wav' }),
  createClip: async () => ({ id: `new${++nextClip}` }),
  defaultClipName: (_k: string, text?: string) => text ?? 'clip',
}));
vi.mock('../checks', () => ({ heardAs: vi.fn() }));

const line = (id: string, castId: string, keeper?: string): DialogueLine => ({
  id,
  castId,
  text: `Line ${id}.`,
  takes: keeper ? [{ clipId: keeper, seed: 1 }] : [],
  keeperClipId: keeper,
  stale: false,
});

function doc(lines: DialogueLine[], extra: Partial<DialogueDoc> = {}): DialogueDoc {
  return {
    cast: [
      { id: 'a', name: 'Ana', voice: { kind: 'registered', name: 'ana' }, hue: 0 },
      { id: 'b', name: 'Ben', voice: { kind: 'registered', name: 'ben' }, hue: 1 },
    ],
    lines,
    gapMs: 250,
    pauses: false,
    checkTakes: false,
    variation: 'balanced',
    sampling: {},
    flow: { enabled: true, contextLines: 4 },
    ...extra,
  };
}

beforeEach(() => {
  durations.clear();
  streamAudio.mockReset();
  streamAudio.mockResolvedValue({ pcm: new Float32Array(441), sampleRate: 44100, finishReason: 'stop', usage: null, ttfaMs: 5, totalMs: 9 });
});

describe('historyFor', () => {
  test('keeps at most contextLines earlier lines with keepers, oldest first', () => {
    for (const id of ['k1', 'k2', 'k3', 'k4']) durations.set(id, 2);
    const d = doc([line('1', 'a', 'k1'), line('2', 'b', 'k2'), line('3', 'a'), line('4', 'b', 'k3'), line('5', 'a', 'k4'), line('6', 'b')], {
      flow: { enabled: true, contextLines: 2 },
    });
    expect(historyFor(d, 5).map((h) => h.clipId)).toEqual(['k3', 'k4']);
    expect(historyFor(d, 5).map((h) => h.speaker)).toEqual([2, 1]);
    // Only earlier lines count, and lines without a keeper are skipped.
    expect(historyFor(d, 3).map((h) => h.lineId)).toEqual(['1', '2']);
    expect(historyFor(d, 0)).toEqual([]);
  });

  test('drops the oldest until the history audio is at most 60 s', () => {
    durations.set('k1', 25).set('k2', 25).set('k3', 20);
    const d = doc([line('1', 'a', 'k1'), line('2', 'b', 'k2'), line('3', 'a', 'k3'), line('4', 'b')]);
    expect(historyFor(d, 3).map((h) => h.clipId)).toEqual(['k2', 'k3']);
    durations.set('k3', 61);
    expect(historyFor(d, 3)).toEqual([]);
  });
});

describe('renderLines', () => {
  test('flow on: in order, whole cast, [speaker:k] input and history of earlier keepers', async () => {
    const d = doc([line('1', 'a'), line('2', 'b')], { pauses: true });
    streamAudio.mockImplementation(async () => {
      // The previous line's keeper is in place before the next request starts.
      durations.set(`new${nextClip + 1}`, 1.5);
      return { pcm: new Float32Array(441), sampleRate: 44100, finishReason: 'stop', usage: null, ttfaMs: 5, totalMs: 9 };
    });
    await renderLines(d, ['2', '1']);
    expect(streamAudio).toHaveBeenCalledTimes(2);
    const [first, second] = streamAudio.mock.calls.map((c) => c[1] as Record<string, unknown>);
    expect(first).toMatchObject({ input: '[speaker:1]Line 1.', voice: 'ana', references: [{ voice: 'ben' }], pauses: true, history: [] });
    expect(second.input).toBe('[speaker:2]Line 2.');
    const history = second.history as { text: string; speaker: number; audio: string }[];
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ text: 'Line 1.', speaker: 1 });
    expect(history[0].audio.startsWith('data:audio/wav;base64,')).toBe(true);
    expect(d.lines[0].keeperClipId).toBe(d.lines[0].takes[0].clipId);
    expect(d.lines[1].takes).toHaveLength(1);
  });

  test('flow off: one voice per line, plain input, no history', async () => {
    const d = doc([line('1', 'a'), line('2', 'b')], { flow: { enabled: false, contextLines: 4 } });
    await renderLines(d, ['1', '2']);
    const bodies = streamAudio.mock.calls.map((c) => c[1] as Record<string, unknown>);
    expect(bodies.map((b) => b.input).sort()).toEqual(['Line 1.', 'Line 2.']);
    expect(bodies.every((b) => !('history' in b) && !('references' in b))).toBe(true);
    expect(bodies.map((b) => b.voice).sort()).toEqual(['ana', 'ben']);
  });

  test('flow on with a Default voice is blocked before any request', async () => {
    const d = doc([line('1', 'a')]);
    d.cast[1].voice = { kind: 'default' };
    await expect(renderLines(d, ['1'])).rejects.toThrow(FLOW_NEEDS_VOICES);
    expect(streamAudio).not.toHaveBeenCalled();
  });
});
