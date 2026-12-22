import { describe, expect, it } from 'vitest';
import { mergeVoices } from '../../lib/voices.svelte';
import { defaultRegion, durationHint, filterStarters, nameProblem, sentRegion, starterLanguages } from './logic';

const sv = (name: string) => ({ name, created_at: 1, duration_s: 20, ref_text: 'Hi.' });
const list = mergeVoices([sv('harper'), sv('callum'), sv('margaux'), sv('ana_test')], {});

describe('starter filters', () => {
  it('lists only the languages present, by English name', () => {
    expect(starterLanguages(list)).toEqual(['en', 'fr']);
  });

  it('filters by language, gender and search, never listing your own voices', () => {
    const all = { lang: '', gender: 'all' as const, query: '' };
    expect(filterStarters(list, all).map((v) => v.name)).toEqual(['callum', 'harper', 'margaux']);
    expect(filterStarters(list, { ...all, lang: 'en' }).map((v) => v.name)).toEqual(['callum', 'harper']);
    expect(filterStarters(list, { ...all, lang: 'en', gender: 'female' }).map((v) => v.name)).toEqual(['harper']);
    expect(filterStarters(list, { ...all, query: 'français' }).map((v) => v.name)).toEqual(['margaux']);
    expect(filterStarters(list, { ...all, query: 'aussie' }).map((v) => v.name)).toEqual(['callum']);
  });
});

describe('nameProblem', () => {
  it('accepts valid names and explains invalid ones', () => {
    expect(nameProblem('ana_test-2')).toBe('');
    expect(nameProblem('ana test')).toMatch(/Letters, numbers/);
    expect(nameProblem('x'.repeat(65))).toMatch(/up to 64/);
    expect(nameProblem('default')).toMatch(/reserved/);
    expect(nameProblem('Default')).toMatch(/reserved/);
    expect(nameProblem('harper', ['harper'])).toBe('That name is taken');
  });
});

describe('reference length', () => {
  it('blocks under 1 s, warns under 3 s, notes the 240 s cut', () => {
    expect(durationHint(0.5)).toEqual({ level: 'bad', text: 'At least 1 s' });
    expect(durationHint(2.1)?.level).toBe('warn');
    expect(durationHint(12)).toBeNull();
    expect(durationHint(300)?.text).toBe('Only the first 240 s are used');
  });

  it('defaults to the first 20 s and sends at most 240 s', () => {
    expect(defaultRegion(252)).toEqual({ start: 0, end: 20 });
    expect(defaultRegion(2.1)).toEqual({ start: 0, end: 2.1 });
    expect(sentRegion({ start: 10, end: 400 })).toEqual({ start: 10, end: 250 });
  });
});
