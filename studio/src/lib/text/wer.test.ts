import { describe, expect, it } from 'vitest';
import { align, isCjk, normalize } from './wer';

describe('normalize', () => {
  it('lowercases, drops punctuation and tags, keeps apostrophes and combining marks', () => {
    expect(normalize("[speaker:1]Okay, here’s the PLAN: we leave at 7! [pause:0.5]")).toBe("okay here's the plan we leave at 7");
    expect(normalize('नमस्ते, दुनिया।')).toBe('नमस्ते दुनिया');
  });
});

describe('isCjk', () => {
  it('detects Han, kana and Hangul', () => {
    expect(['今日は', 'カタカナ', '안녕하세요', '中文', 'Hello'].map(isCjk)).toEqual([true, true, true, true, false]);
  });
});

describe('align', () => {
  it('scores an identical sentence 0 after punctuation and tag removal', () => {
    const a = align("Okay, here's the plan: we leave at seven. [pause:0.5] I know!", "okay here's the plan we leave at seven i know");
    expect(a).toMatchObject({ errors: 0, rate: 0, refLen: 10, unit: 'WER' });
    expect(a.ops.every((o) => o.op === 'ok')).toBe(true);
  });

  it('finds one substitution', () => {
    const a = align('we leave at seven', 'we leave at eleven');
    expect(a.errors).toBe(1);
    expect(a.rate).toBe(0.25);
    expect(a.ops[3]).toEqual({ op: 'sub', ref: 'seven', hyp: 'eleven' });
  });

  it('places deletions and insertions in reading order', () => {
    const a = align('one two three', 'one three four');
    expect(a.ops).toEqual([
      { op: 'ok', ref: 'one', hyp: 'one' },
      { op: 'del', ref: 'two' },
      { op: 'ok', ref: 'three', hyp: 'three' },
      { op: 'ins', hyp: 'four' },
    ]);
    expect(a.errors).toBe(2);
  });

  it('shows words as written while comparing them normalized', () => {
    const a = align("Okay, we leave at seven. [pause:0.5] I know!", 'okay we leave at eleven i know');
    expect(a.errors).toBe(1);
    expect(a.ops[0]).toEqual({ op: 'ok', ref: 'Okay,', hyp: 'okay' });
    expect(a.ops[4]).toEqual({ op: 'sub', ref: 'seven.', hyp: 'eleven' });
    expect(a.ops.at(-1)).toEqual({ op: 'ok', ref: 'know!', hyp: 'know' });
  });

  it('scores Japanese by characters', () => {
    const a = align('今日は良い天気です。', '今日は悪い天気です');
    expect(a).toMatchObject({ unit: 'CER', refLen: 9, errors: 1 });
    expect(a.ops.find((o) => o.op === 'sub')).toEqual({ op: 'sub', ref: '良', hyp: '悪' });
  });

  it('handles empty sides', () => {
    expect(align('', '')).toMatchObject({ rate: 0, errors: 0 });
    expect(align('', 'noise')).toMatchObject({ rate: 1, errors: 1 });
    expect(align('hello there', '')).toMatchObject({ rate: 1, errors: 2 });
  });
});
