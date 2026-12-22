import { describe, expect, it } from 'vitest';
import { parseSoundRequest, soundRequest } from './sound-prompt';

describe('soundRequest', () => {
  it('states lengths up to 30 s on a Duration line, with headroom in max_seconds', () => {
    expect(soundRequest('  Rain on a tin roof ', 4)).toEqual({ prompt: 'Rain on a tin roof\nDuration: 4 s.', max_seconds: 7 });
    expect(soundRequest('Rain', 30)).toEqual({ prompt: 'Rain\nDuration: 30 s.', max_seconds: 40 });
    expect(soundRequest('Rain', 2.5).prompt).toBe('Rain\nDuration: 2.5 s.');
  });

  it('sends longer lengths unstated, cut at max_seconds', () => {
    expect(soundRequest('Rain', 45)).toEqual({ prompt: 'Rain', max_seconds: 45 });
  });

  it('round-trips through parseSoundRequest', () => {
    for (const s of [1, 2.5, 8, 30, 45]) {
      const req = soundRequest('A door. It creaks.', s);
      expect(parseSoundRequest(req.prompt, req.max_seconds)).toEqual({ prompt: 'A door. It creaks.', seconds: s });
    }
  });
});
