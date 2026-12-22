import { describe, expect, it } from 'vitest';
import { dimension } from './grid';
import {
  bestTake,
  childGenerations,
  keptToast,
  newSpeakDoc,
  paramsOf,
  planGrid,
  planNote,
  planTakes,
  pruneUnfinished,
  rootGenerations,
  sentencePlan,
  speechBody,
  summary,
  type Generation,
  type SpeakDoc,
} from './speak';

function doc(patch: Partial<SpeakDoc> = {}): SpeakDoc {
  return { ...newSpeakDoc([{ kind: 'registered', name: 'harper' }]), script: 'Hello there.', ...patch };
}

function rendered(g: Generation, prefix = 'clip'): Generation {
  return { ...g, takes: g.takes.map((t, i) => ({ ...t, clipId: `${prefix}${i}` })) };
}

describe('planTakes', () => {
  it('labels takes A–D with one seed each and the preset sampling', () => {
    const g = planTakes(paramsOf(doc({ variation: 'steady', instructions: '  A narrator. ' })), [1, 2, 3]);
    expect(g.takes.map((t) => t.label)).toEqual(['A', 'B', 'C']);
    expect(g.takes.map((t) => t.seed)).toEqual([1, 2, 3]);
    expect(g.takes[0].sampling).toEqual({ temperature: 0.6, top_p: 0.6 });
    expect(g.takes[0].instructions).toBe('A narrator.');
  });

  it('sends exactly the moved sliders in the custom state', () => {
    const g = planTakes(paramsOf(doc({ variation: 'custom', sampling: { top_k: 40 } })), [7]);
    expect(g.takes[0].sampling).toEqual({ top_k: 40 });
  });
});

describe('planNote', () => {
  const parent = rendered(planTakes(paramsOf(doc({ instructions: 'A narrator.', variation: 'adventurous' })), [1]));

  it('makes A and B with the parent Variation and C Wildcard, nested under the take', () => {
    const g = planNote(parent, parent.takes[0], 'Slower', [4, 5, 6]);
    expect(g).not.toBeNull();
    expect(g?.parentTakeId).toBe('clip0');
    expect(g?.note).toBe('Slower');
    expect(g?.takes.map((t) => t.instructions)).toEqual(Array(3).fill('A narrator. Speak more slowly.'));
    expect(g?.takes.map((t) => t.sampling)).toEqual([
      { temperature: 0.95, top_p: 0.85 },
      { temperature: 0.95, top_p: 0.85 },
      { temperature: 1.0, top_p: 0.9 },
    ]);
    expect(g?.takes.map((t) => !!t.wildcard)).toEqual([false, false, true]);
  });

  it("stacks: a note on a child take builds on that take's instructions", () => {
    const child = rendered(planNote(parent, parent.takes[0], 'Slower', [4, 5, 6]) as Generation, 'kid');
    const grand = planNote(child, child.takes[2], 'Warmer', [7, 8, 9]);
    expect(grand?.takes[0].instructions).toBe('A narrator. Speak more slowly. Warmer, friendlier delivery.');
    expect(grand?.params.instructions).toBe('A narrator. Speak more slowly. Warmer, friendlier delivery.');
  });

  it('adds a period to free text and refuses past 4096 chars', () => {
    expect(planNote(parent, parent.takes[0], 'Stress the word plan', [1, 2, 3])?.takes[0].instructions).toBe('A narrator. Stress the word plan.');
    const long = rendered(planTakes(paramsOf(doc({ instructions: 'x'.repeat(4090) })), [1]));
    expect(planNote(long, long.takes[0], 'Slower', [1, 2, 3])).toBeNull();
  });
});

describe('planGrid', () => {
  it('makes 9 cells on one seed, A across and B down', () => {
    const g = planGrid(paramsOf(doc({ instructions: 'A narrator.' })), dimension('Pace'), dimension('Energy'), 42);
    expect(g.kind).toBe('grid');
    expect(g.dims).toEqual({ a: 'Pace', b: 'Energy' });
    expect(g.takes).toHaveLength(9);
    expect(new Set(g.takes.map((t) => t.seed))).toEqual(new Set([42]));
    const slowExcited = g.takes.find((t) => t.cell?.col === 0 && t.cell.row === 2);
    expect(slowExcited?.label).toBe('slow · excited');
    expect(slowExcited?.instructions).toBe('A narrator. Slow pace. Excited, high energy.');
    expect(g.takes.find((t) => t.label === 'natural · neutral')?.instructions).toBe('A narrator.');
  });

  it('makes 3 cells with A only', () => {
    expect(planGrid(paramsOf(doc()), dimension('Volume'), undefined, 1).takes.map((t) => t.label)).toEqual(['whisper', 'normal', 'projected']);
  });
});

describe('speechBody', () => {
  it('omits empty instructions and pauses, adds max_new_tokens from Max length', () => {
    const p = paramsOf(doc({ maxSeconds: 10 }));
    const g = planTakes(p, [9]);
    expect(speechBody(p, g.takes[0], { voice: 'harper' })).toEqual({ input: 'Hello there.', voice: 'harper', seed: 9, max_new_tokens: 150 });
  });

  it('sends pauses, the take instructions and sampling', () => {
    const p = paramsOf(doc({ pauses: true, instructions: 'Calm.', variation: 'steady' }));
    const g = planTakes(p, [3]);
    expect(speechBody(p, g.takes[0], {})).toEqual({ input: 'Hello there.', instructions: 'Calm.', pauses: true, seed: 3, temperature: 0.6, top_p: 0.6 });
  });
});

describe('Best of N', () => {
  it('picks the lowest rate; ties go to the earliest; unmeasured takes are skipped', () => {
    expect(bestTake([0.1, 0.05, 0.05])).toBe(1);
    expect(bestTake([null, 0.2, undefined])).toBe(1);
    expect(bestTake([null, undefined])).toBe(-1);
  });

  it('words the toast', () => {
    expect(keptToast('B', 0.011, 'WER')).toBe('Kept B: closest to the script (WER 1.1%)');
  });
});

describe('generation tree', () => {
  it('nests note generations under their take and keeps orphans at the top', () => {
    const root = rendered(planTakes(paramsOf(doc()), [1, 2]));
    const child = planNote(root, root.takes[1], 'Faster', [3, 4, 5]) as Generation;
    const orphan = { ...child, id: 'orphan', parentTakeId: 'gone' };
    const gens = [orphan, child, root];
    expect(rootGenerations(gens).map((g) => g.id)).toEqual(['orphan', root.id]);
    expect(childGenerations(gens, 'clip1').map((g) => g.id)).toEqual([child.id]);
    expect(childGenerations(gens, null)).toEqual([]);
  });

  it('drops unfinished takes and empty generations', () => {
    const done = rendered(planTakes(paramsOf(doc()), [1]));
    const half = planTakes(paramsOf(doc()), [1, 2]);
    half.takes[0].clipId = 'x';
    const none = planTakes(paramsOf(doc()), [1]);
    const out = pruneUnfinished([done, half, none]);
    expect(out.map((g) => g.takes.length)).toEqual([1, 1]);
  });

  it('summarizes a generation', () => {
    const g = planTakes(paramsOf(doc({ instructions: 'a calm narrator' })), [1, 2]);
    expect(summary(g, 'Harper')).toBe("Harper · 'a calm narrator' · Balanced · seeds 1, 2");
    const grid = planGrid(paramsOf(doc()), dimension('Pace'), dimension('Energy'), 5);
    expect(summary(grid, 'Harper')).toBe('Grid · Pace × Energy · Balanced · seed 5');
  });
});

describe('sentencePlan', () => {
  it('splits by sentence, keeps tags, names the cast', () => {
    const p = sentencePlan('One fish. [pause:0.5] Two fish. Red fish.', 'Default');
    expect(p.lines).toEqual(['One fish.', '[pause:0.5] Two fish.', 'Red fish.']);
    expect(p.castName).toBe('Narrator');
    expect(sentencePlan('Hi. There.', 'Harper').castName).toBe('Harper');
  });

  it('titles with the first 40 chars', () => {
    expect(sentencePlan('a'.repeat(50), 'Harper').title).toBe(`${'a'.repeat(40)}…`);
  });
});
