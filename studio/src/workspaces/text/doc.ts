/**
 * The Text workspace's document and its pure editing rules: sampling presets and the dials they move, and the
 * highlighted continuation (Accept keeps it, Undo removes it).
 */
import type { VoiceRef } from '../../lib/api/voice-ref';
import type { Sampling } from '../../lib/variation';
import { defaultVoice } from '../../lib/voices.svelte';

export type TextPreset = 'creative' | 'precise' | 'custom';
export type ReadScope = 'selection' | 'document';
export type DialKey = 'temperature' | 'top_p' | 'repetition_penalty';

/** A range of the document: `[start, end)` in UTF-16 code units. */
export interface Range {
  start: number;
  end: number;
}

export interface TextDoc {
  text: string;
  preset: TextPreset;
  /** Exactly the sampling fields sent with Continue. */
  sampling: Sampling;
  maxTokens: number;
  voiceRefs: VoiceRef[];
  readScope: ReadScope;
  /** The continuation still highlighted (not yet accepted). */
  pending: Range | null;
  /** The text of the most recently accepted continuation (it gets a Then… strip). */
  accepted: string | null;
}

export const PRESET_SAMPLING: Record<Exclude<TextPreset, 'custom'>, Sampling> = {
  creative: { temperature: 0.8, top_p: 0.95, repetition_penalty: 1.3 },
  precise: { temperature: 0 },
};

export const MAX_TOKENS = { min: 20, max: 800, default: 200 } as const;

export function newTextDoc(): TextDoc {
  return {
    text: '',
    preset: 'creative',
    sampling: { ...PRESET_SAMPLING.creative },
    maxTokens: MAX_TOKENS.default,
    voiceRefs: [defaultVoice('harper')],
    readScope: 'document',
    pending: null,
    accepted: null,
  };
}

/** Choosing a preset: Creative and Precise replace the sampling; Custom keeps the current dials. */
export function applyPreset(doc: Pick<TextDoc, 'preset' | 'sampling'>, preset: TextPreset): void {
  doc.preset = preset;
  if (preset !== 'custom') doc.sampling = { ...PRESET_SAMPLING[preset] };
}

/** Moving a dial sets that field (sent exactly as shown) and switches the preset to Custom. */
export function setDial(doc: Pick<TextDoc, 'preset' | 'sampling'>, key: DialKey, value: number): void {
  doc.sampling = { ...doc.sampling, [key]: value };
  doc.preset = 'custom';
}

/** The highlighted continuation's text. */
export function pendingText(doc: Pick<TextDoc, 'text' | 'pending'>): string {
  return doc.pending ? doc.text.slice(doc.pending.start, doc.pending.end) : '';
}

/** Accept: the continuation stays in the text and loses its highlight; it becomes the accepted result. */
export function acceptPending(doc: Pick<TextDoc, 'text' | 'pending' | 'accepted'>): void {
  if (!doc.pending) return;
  const text = pendingText(doc);
  doc.pending = null;
  if (text.trim()) doc.accepted = text.trim();
}

/** Undo continuation: removes the highlighted text. */
export function undoPending(doc: Pick<TextDoc, 'text' | 'pending'>): void {
  if (!doc.pending) return;
  const { start, end } = doc.pending;
  doc.text = doc.text.slice(0, start) + doc.text.slice(end);
  doc.pending = null;
}

/** What Read aloud speaks: the selection (when that scope is chosen and non-empty) or the whole document. */
export function readText(text: string, scope: ReadScope, selection: Range): string {
  const sel = text.slice(Math.min(selection.start, selection.end), Math.max(selection.start, selection.end));
  return (scope === 'selection' && sel.trim() ? sel : text).trim();
}

/** Inserts `insert` into `text` at `range` (replacing it), padded with spaces; returns the text and the new caret. */
export function insertAt(text: string, range: Range, insert: string): { text: string; caret: number } {
  const before = text.slice(0, range.start);
  const after = text.slice(range.end);
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  const head = before + lead + insert;
  return { text: head + trail + after, caret: head.length };
}
