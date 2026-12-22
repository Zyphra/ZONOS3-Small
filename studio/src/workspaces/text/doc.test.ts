import { describe, expect, it } from 'vitest';
import { acceptPending, applyPreset, insertAt, newTextDoc, readText, setDial, undoPending } from './doc';

describe('text presets', () => {
  it('starts on Creative with its exact sampling', () => {
    const d = newTextDoc();
    expect(d.preset).toBe('creative');
    expect(d.sampling).toEqual({ temperature: 0.8, top_p: 0.95, repetition_penalty: 1.3 });
    expect(d.maxTokens).toBe(200);
  });

  it('Precise is greedy only; Custom keeps the dials', () => {
    const d = newTextDoc();
    applyPreset(d, 'precise');
    expect(d.sampling).toEqual({ temperature: 0 });
    setDial(d, 'top_p', 0.5);
    applyPreset(d, 'custom');
    expect(d.sampling).toEqual({ temperature: 0, top_p: 0.5 });
  });

  it('moving a dial switches to Custom and is sent as set', () => {
    const d = newTextDoc();
    setDial(d, 'temperature', 1.1);
    expect(d.preset).toBe('custom');
    expect(d.sampling).toEqual({ temperature: 1.1, top_p: 0.95, repetition_penalty: 1.3 });
    applyPreset(d, 'creative');
    expect(d.sampling.temperature).toBe(0.8);
  });
});

describe('continuation', () => {
  const withPending = () => ({ ...newTextDoc(), text: 'Once upon a time and the story went on.', pending: { start: 16, end: 39 } });

  it('Accept keeps the text and records it as the accepted result', () => {
    const d = withPending();
    acceptPending(d);
    expect(d.text).toBe('Once upon a time and the story went on.');
    expect(d.pending).toBeNull();
    expect(d.accepted).toBe('and the story went on.');
  });

  it('Undo removes exactly the continuation', () => {
    const d = withPending();
    undoPending(d);
    expect(d.text).toBe('Once upon a time');
    expect(d.pending).toBeNull();
    expect(d.accepted).toBeNull();
  });
});

describe('readText and insertAt', () => {
  it('reads the selection only when chosen and non-empty', () => {
    expect(readText(' One. Two. ', 'selection', { start: 1, end: 5 })).toBe('One.');
    expect(readText(' One. Two. ', 'selection', { start: 3, end: 3 })).toBe('One. Two.');
    expect(readText(' One. Two. ', 'document', { start: 1, end: 5 })).toBe('One. Two.');
  });

  it('pads inserted text with spaces', () => {
    expect(insertAt('Hello world', { start: 5, end: 5 }, 'there')).toEqual({ text: 'Hello there world', caret: 11 });
    expect(insertAt('', { start: 0, end: 0 }, 'Hi')).toEqual({ text: 'Hi', caret: 2 });
  });
});
