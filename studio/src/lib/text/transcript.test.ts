import { describe, expect, it } from 'vitest';
import { segmentText, segments } from './transcript';

describe('segments', () => {
  it('splits at speaker tags and turns pauses into parts', () => {
    expect(segments('[speaker:1]Good evening.[pause:0.5] [speaker:2]Hi.')).toEqual([
      { speaker: 1, parts: [{ text: 'Good evening.' }, { pause: 0.5 }] },
      { speaker: 2, parts: [{ text: 'Hi.' }] },
    ]);
  });

  it('keeps unlabelled text, backchannels and invalid tags', () => {
    expect(segments('Hello [pause:0.2] there.[backchannel:speaker:2]Mhm.')).toEqual([
      { speaker: null, parts: [{ text: 'Hello [pause:0.2] there.' }] },
      { speaker: 2, backchannel: true, parts: [{ text: 'Mhm.' }] },
    ]);
  });

  it('drops empty segments', () => {
    expect(segments('[speaker:1] [speaker:2]Yes.')).toEqual([{ speaker: 2, parts: [{ text: 'Yes.' }] }]);
  });
});

describe('segmentText', () => {
  it('rebuilds script text with or without pauses', () => {
    const [seg] = segments('[speaker:1]Wait.[pause:1.5]Now go.');
    expect(segmentText(seg)).toBe('Wait. [pause:1.5] Now go.');
    expect(segmentText(seg, false)).toBe('Wait. Now go.');
  });
});
