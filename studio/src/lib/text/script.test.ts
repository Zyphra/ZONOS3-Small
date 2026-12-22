import { describe, expect, it } from 'vitest';
import { draftLines, parseScript } from './script';

describe('parseScript', () => {
  it('parses Name: lines, matching cast names case-insensitively', () => {
    expect(parseScript('maya: Ready?\nTheo:Always. [pause:0.5] Let us go.\n  and then some.\nZed: Hi', ['Maya', 'Theo'])).toEqual([
      { name: 'Maya', speakerIndex: null, text: 'Ready?' },
      { name: 'Theo', speakerIndex: null, text: 'Always. [pause:0.5] Let us go. and then some.' },
      { name: 'Zed', speakerIndex: null, text: 'Hi' },
    ]);
  });

  it('parses [speaker:k] lines with or without a space', () => {
    expect(parseScript('[speaker:1]Good evening.\n[speaker:2] Hi.\n[speaker 1]Bye.')).toEqual([
      { name: 'Speaker 1', speakerIndex: 1, text: 'Good evening.' },
      { name: 'Speaker 2', speakerIndex: 2, text: 'Hi.' },
      { name: 'Speaker 1', speakerIndex: 1, text: 'Bye.' },
    ]);
  });

  it('drops text before the first speaker line and finds nothing in prose', () => {
    expect(parseScript('A title\n\nMaya: Hi.')).toEqual([{ name: 'Maya', speakerIndex: null, text: 'Hi.' }]);
    expect(parseScript('Just one plain sentence. And another.')).toEqual([]);
  });
});

describe('draftLines', () => {
  it('keeps cast lines and marks the streaming tail as not done', () => {
    const text = 'Maya: Hello there.\nTheo: Hi Maya.\nNarrator: (laughs)\nMaya: How are';
    expect(draftLines(text, ['Maya', 'Theo'])).toEqual([
      { name: 'Maya', text: 'Hello there.', done: true },
      { name: 'Theo', text: 'Hi Maya.', done: true },
      { name: 'Maya', text: 'How are', done: false },
    ]);
  });
});
