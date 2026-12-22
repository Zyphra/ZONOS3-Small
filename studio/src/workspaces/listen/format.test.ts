import { describe, expect, test } from 'vitest';
import type { ContentPart } from '../../lib/api/text';
import { clock, notesMarkdown, threadMessages, transcriptMarkdown, transcriptPlain } from './format';

const T = '[speaker:1]Hi everyone.[pause:0.5] We moved it. [speaker:2]Thursday works.';

describe('transcript exports', () => {
  test('plain text names speakers (renamed or "Speaker k") and drops pause tags', () => {
    expect(transcriptPlain(T, { 1: 'Ana' })).toBe('Ana: Hi everyone. We moved it.\n\nSpeaker 2: Thursday works.');
  });
  test('a transcript without speakers is its text without tags', () => {
    expect(transcriptPlain('Hello [pause:1.5] there.')).toBe('Hello there.');
  });
  test('markdown has a title and bold names', () => {
    expect(transcriptMarkdown('Team sync', T)).toBe('# Team sync\n\n**Speaker 1:** Hi everyone. We moved it.\n\n**Speaker 2:** Thursday works.\n');
  });
  test('notes markdown keeps the section order and the caveat', () => {
    const md = notesMarkdown('Team sync', { transcript: T, summary: '- Moved to Thursday', actions: '- Ana: notes' }, { 1: 'Ana' });
    expect(md.indexOf('## Summary')).toBeLessThan(md.indexOf('## Action items'));
    expect(md.indexOf('## Action items')).toBeLessThan(md.indexOf('## Transcript'));
    expect(md).toContain('**Ana:** Hi everyone.');
    expect(md.trimEnd().endsWith('_Written by the model: check it against the recording._')).toBe(true);
  });
});

describe('threadMessages', () => {
  const audio: ContentPart = { type: 'input_audio', input_audio: { format: 'wav', data: 'AAA' } };
  test('the first question carries the audio', () => {
    expect(threadMessages(audio, [], 'What is said?')).toEqual([{ role: 'user', content: [audio, { type: 'text', text: 'What is said?' }] }]);
  });
  test('follow-ups are text only, after the earlier answers', () => {
    const msgs = threadMessages(audio, [{ question: 'Q1', answer: 'A1' }], 'Q2');
    expect(msgs).toEqual([
      { role: 'user', content: [audio, { type: 'text', text: 'Q1' }] },
      { role: 'assistant', content: 'A1' },
      { role: 'user', content: 'Q2' },
    ]);
  });
});

test('clock', () => {
  expect(clock(105)).toBe('1:45');
  expect(clock(2.14, true)).toBe('0:02.1');
});
