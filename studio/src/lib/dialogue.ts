/**
 * The Dialogue document: cast, lines, takes. Shared because several surfaces create dialogues (Re-speak, Send to
 * Dialogue, Edit by sentence, drop onto Dialogue lines), not only the Dialogue workspace.
 */
import type { VoiceRef } from './api/voice-ref';
import { createDoc } from './store/docs.svelte';
import type { Sampling, VariationState } from './variation';
import { defaultVoice, findVoice } from './voices.svelte';

export interface CastMember {
  id: string;
  name: string;
  voice: VoiceRef;
  /** Speaker palette index 0–5, assigned in cast order. */
  hue: number;
}

export interface LineTake {
  clipId: string;
  seed: number;
  /** Error rate of the Heard-as check, when it ran. */
  wer?: number;
  unit?: 'WER' | 'CER';
  parentTakeId?: string;
  note?: string;
}

export interface DialogueLine {
  id: string;
  castId: string;
  text: string;
  instructions?: string;
  takes: LineTake[];
  keeperClipId?: string;
  /** Text, voice or instructions changed since the keeper was rendered. */
  stale: boolean;
  /** Written by the model ("Draft" badge). */
  draft?: boolean;
}

export interface DialogueDoc {
  cast: CastMember[];
  lines: DialogueLine[];
  gapMs: number;
  pauses: boolean;
  checkTakes: boolean;
  variation: VariationState;
  sampling: Sampling;
  flow: { enabled: boolean; contextLines: number };
}

export const lineId = (): string => `l${Math.random().toString(36).slice(2, 10)}`;
export const castId = (): string => `c${Math.random().toString(36).slice(2, 10)}`;

/** A cast member; a starter voice gives it the voice's display name when no name is given. */
export function castMember(name: string | null, voice: VoiceRef, hue: number): CastMember {
  const starter = voice.kind === 'registered' ? findVoice(voice.name) : undefined;
  return { id: castId(), name: name ?? starter?.display ?? `Speaker ${hue + 1}`, voice, hue: hue % 6 };
}

/** The default cast: Harper and Callum when installed, else "Speaker 1" and "Speaker 2" with Default voices. */
export function defaultCast(): CastMember[] {
  const a = defaultVoice('harper');
  const b = defaultVoice('callum');
  if (a.kind === 'registered' && b.kind === 'registered') return [castMember(null, a, 0), castMember(null, b, 1)];
  return [castMember('Speaker 1', { kind: 'default' }, 0), castMember('Speaker 2', { kind: 'default' }, 1)];
}

export function newDialogue(partial: Partial<DialogueDoc> = {}): DialogueDoc {
  return {
    cast: partial.cast ?? defaultCast(),
    lines: partial.lines ?? [],
    gapMs: partial.gapMs ?? 250,
    pauses: partial.pauses ?? false,
    checkTakes: partial.checkTakes ?? true,
    variation: partial.variation ?? 'balanced',
    sampling: partial.sampling ?? {},
    flow: partial.flow ?? { enabled: false, contextLines: 4 },
  };
}

export function newLine(castId: string, text: string, extra: Partial<DialogueLine> = {}): DialogueLine {
  return { id: lineId(), castId, text, takes: [], stale: false, ...extra };
}

/**
 * Builds cast + lines from speaker-labelled lines: `name` (or "Speaker k" for index k) picks or creates the cast
 * member. Existing `cast` members are reused by name (case-insensitive).
 */
export function linesFromScript(
  rows: { name: string; text: string; instructions?: string }[],
  cast: CastMember[] = [],
  extra: Partial<DialogueLine> = {},
): { cast: CastMember[]; lines: DialogueLine[] } {
  const out = [...cast];
  const lines: DialogueLine[] = [];
  for (const r of rows) {
    let m = out.find((c) => c.name.toLowerCase() === r.name.toLowerCase());
    if (!m) {
      m = castMember(r.name, { kind: 'default' }, out.length);
      out.push(m);
    }
    lines.push(newLine(m.id, r.text, { instructions: r.instructions, ...extra }));
  }
  return { cast: out, lines };
}

/** Stores a new dialogue doc and resolves to its id. */
export function createDialogue(title: string, data: Partial<DialogueDoc>): Promise<string> {
  return createDoc<DialogueDoc>('dialogue', title || 'Untitled dialogue', newDialogue(data));
}
