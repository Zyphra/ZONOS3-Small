import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ServerVoice } from './api/voices';
import { ageLabel, defaultVoice, firstSentence, languageLabel, mergeVoices, previewText, refreshVoices, voices } from './voices.svelte';

const server = (name: string, created = 1000, refText = 'Hi there. More.') => ({ name, created_at: created, duration_s: 20, ref_text: refText });

afterEach(() => vi.unstubAllGlobals());

describe('mergeVoices', () => {
  test('a roster name becomes a starter with its display name; an unknown name is your own', () => {
    const list = mergeVoices([server('callum'), server('ana_test', 5), server('harper'), server('old_one', 1)], { ana_test: { hue: 4, description: 'Me' } });
    expect(list.map((v) => v.name)).toEqual(['ana_test', 'old_one', 'callum', 'harper']);
    const harper = list.find((v) => v.name === 'harper');
    expect(harper).toMatchObject({ display: 'Harper', starter: true, lang: 'en', gender: 'female', blurb: 'Warm American storyteller' });
    const callum = list.find((v) => v.name === 'callum');
    expect(callum?.tags).toEqual(['roomy']);
    expect(harper?.hue).not.toBe(callum?.hue);
    const ana = list.find((v) => v.name === 'ana_test');
    expect(ana).toMatchObject({ display: 'ana_test', starter: false, hue: 4, description: 'Me' });
    expect(ageLabel(harper!)).toBe('F · 30s');
    expect(languageLabel('en')).toBe('English · English');
  });
});

describe('firstSentence', () => {
  test('cuts at the first sentence end in English, Japanese and Hindi', () => {
    expect(firstSentence('Hello there. This is a starter voice.')).toBe('Hello there.');
    expect(firstSentence('It costs 3.5 euros! Cheap.')).toBe('It costs 3.5 euros!');
    expect(firstSentence('こんにちは。元気ですか。')).toBe('こんにちは。');
    expect(firstSentence('नमस्ते, आप कैसे हैं। मैं ठीक हूँ।')).toBe('नमस्ते, आप कैसे हैं।');
  });

  test('caps at 160 chars, and falls back for an empty transcript', () => {
    expect(firstSentence('a'.repeat(300))).toHaveLength(160);
    const [silent] = mergeVoices([server('quiet', 1, '')], {});
    expect(previewText(silent)).toBe('Hello! This is how I sound when I read a sentence aloud.');
  });
});

describe('defaultVoice', () => {
  test('falls back to Default when the server lacks the starter', async () => {
    const reply = (uploaded: ServerVoice[]) =>
      vi.fn(async () => new Response(JSON.stringify({ voices: ['default', ...uploaded.map((u) => u.name)], uploaded_voices: uploaded })));
    vi.stubGlobal('fetch', reply([server('harper')]));
    await refreshVoices();
    expect(voices.loaded).toBe(true);
    expect(defaultVoice('harper')).toEqual({ kind: 'registered', name: 'harper' });
    expect(defaultVoice('callum')).toEqual({ kind: 'default' });
    vi.stubGlobal('fetch', reply([]));
    await refreshVoices();
    expect(defaultVoice('harper')).toEqual({ kind: 'default' });
  });
});
