import { describe, expect, it } from 'vitest';
import { hasPause, pauseBucket, scanSoundTags, scanTags, stripTags, tagMatches } from './tags';

describe('scanTags', () => {
  it('reads a pause under 0.35 s as invalid', () => {
    expect(scanTags('Wait[pause:0.3]now')).toEqual([{ start: 4, end: 15, kind: 'pause', value: 0.3, valid: false }]);
  });

  it('accepts the s suffix and snaps to the bucket edge', () => {
    expect(scanTags('[pause:2s]')[0]).toMatchObject({ kind: 'pause', value: 2, valid: true, bucket: 2 });
    expect(scanTags('[pause:2.4]')[0]).toMatchObject({ bucket: 2 });
    expect(scanTags('[pause:9]')[0]).toMatchObject({ bucket: 5 });
  });

  it('reads speaker and backchannel tags, valid for 1–16', () => {
    expect(scanTags('[speaker 3]Hi')[0]).toMatchObject({ kind: 'speaker', value: 3, valid: true });
    expect(scanTags('[speaker:17]')[0]).toMatchObject({ kind: 'speaker', value: 17, valid: false });
    expect(scanTags('[backchannel:speaker:2]mhm')[0]).toMatchObject({ kind: 'backchannel', value: 2, valid: true, end: 23 });
  });

  it('ignores lookalikes', () => {
    expect(scanTags('[pause] [speaker:] [pause:abc] [speaker:100]')).toEqual([]);
  });
});

describe('pauseBucket', () => {
  it('matches the server edges, exact edges included', () => {
    expect([0.34, 0.35, 0.64, 0.65, 4.99, 5, 30].map(pauseBucket)).toEqual([null, 0.35, 0.5, 0.65, 3.7, 5, 5]);
  });
});

describe('stripTags', () => {
  const t = '[speaker:1]Good evening.[pause:0.5] [speaker:2]Hi.\n[speaker:1]Bye.';
  it('removes every tag and tidies spaces, keeping lines', () => {
    expect(stripTags(t)).toBe('Good evening. Hi.\nBye.');
  });
  it('keeps pause tags on request', () => {
    expect(stripTags(t, { keepPauses: true })).toBe('Good evening.[pause:0.5] Hi.\nBye.');
  });
});

describe('hasPause', () => {
  it('counts only pauses the model reads', () => {
    expect(hasPause('a [pause:0.5] b')).toBe(true);
    expect(hasPause('a [pause:0.2] b [speaker:1]')).toBe(false);
  });
});

describe('scanSoundTags', () => {
  it('finds the trained sound tags in any letter case, not other bracketed words or pauses', () => {
    expect(scanSoundTags('Ha! [Laughter] okay [throat clearing] [door slams] [pause:1]')).toEqual([
      { start: 4, end: 14 },
      { start: 20, end: 37 },
    ]);
  });
});

describe('tagMatches', () => {
  it('matches a case-insensitive prefix of the entry or of one of its words', () => {
    expect(tagMatches('[Laughter]', 'laugh')).toBe(true);
    expect(tagMatches('[Throat Clearing]', 'clear')).toBe(true);
    expect(tagMatches('[pause:0.35]', 'pause:0.3')).toBe(true);
    expect(tagMatches('[Sigh]', '')).toBe(true);
    expect(tagMatches('[Laughter]', 'ughter')).toBe(false);
  });
});
