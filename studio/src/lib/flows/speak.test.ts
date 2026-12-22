import { describe, expect, test } from 'vitest';
import { splitForReading } from './speak';

describe('splitForReading', () => {
  test('packs whole paragraphs, splits a long paragraph at sentences, never exceeds the limit', () => {
    const sentence = 'The keeper climbed the stairs again. ';
    const long = sentence.repeat(10).trim();
    const text = `Short one.\n\nShort two.\n\n${long}`;
    const parts = splitForReading(text, 100);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0].startsWith('Short one.\n\nShort two.\n\nThe keeper')).toBe(true);
    expect(parts.every((p) => p.length <= 100)).toBe(true);
    expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' '));
    expect(parts[1]).toBe(`${sentence.trim()} ${sentence.trim()}`);
  });

  test('a sentence over the limit is cut at a space', () => {
    const parts = splitForReading('word '.repeat(50).trim(), 32);
    expect(parts.every((p) => p.length <= 32 && !p.startsWith(' '))).toBe(true);
    expect(parts.join(' ').split(' ')).toHaveLength(50);
  });
});
