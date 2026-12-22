import { describe, expect, it } from 'vitest';
import { pickReference, type Utterance } from './interpreter.svelte';

const utt = (id: string, side: 0 | 1, duration: number, transcript?: string | null): Utterance => ({
  id,
  side,
  created: 0,
  duration,
  target: 'English',
  transcript,
});

describe('pickReference ("My voice")', () => {
  it('takes the speaker’s latest utterances within 20 s, oldest first, with their transcripts', () => {
    const ref = pickReference([utt('a', 0, 9, 'one'), utt('b', 1, 5, 'other'), utt('c', 0, 6, 'two'), utt('d', 0, 7, 'three')], 0);
    expect(ref.utterances.map((u) => u.id)).toEqual(['c', 'd']);
    expect(ref.seconds).toBe(13);
    expect(ref.text).toBe('two three');
  });

  it('drops ref_text when one transcript is missing, and caps a long utterance at 20 s', () => {
    expect(pickReference([utt('a', 1, 4, null), utt('b', 1, 3, 'hi')], 1).text).toBeNull();
    const long = pickReference([utt('a', 0, 2, 'x'), utt('b', 0, 31, 'y')], 0);
    expect(long.utterances.map((u) => u.id)).toEqual(['b']);
    expect(long.seconds).toBe(20);
  });

  it('is empty for a side that has not spoken', () => {
    expect(pickReference([utt('a', 0, 3, 'x')], 1)).toEqual({ utterances: [], seconds: 0, text: null });
  });
});
