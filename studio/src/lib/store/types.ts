/** Persisted shapes shared across the studio: clips, notes, provenance, docs. */

export type ClipKind = 'recording' | 'upload' | 'speech' | 'sound' | 'continuation' | 'stitch' | 'dialogue' | 'turn';

export type NoteKind = 'transcript' | 'translation' | 'caption' | 'answer' | 'summary' | 'actions' | 'heard';

export interface Region {
  start: number;
  end: number;
}

export interface Note {
  id: string;
  kind: NoteKind;
  text: string;
  /** Request params; `instrument` holds an InstrumentRecord when the note came from the registry. */
  params: Record<string, unknown>;
  created: number;
  question?: string;
}

/** What an instrument run consumed: a clip, a clip's note, or free text. */
export type InstrumentInput = { clipId: string } | { clipId: string; noteId: string } | { text: string };

export interface InstrumentRecord {
  instrument: string;
  options: Record<string, unknown>;
  input: InstrumentInput;
}

export interface RecipeRecord {
  id: string;
  options: Record<string, unknown>;
  run: { instrument: string; output: { clipId: string } | { noteId: string } }[];
}

export interface Provenance {
  route: string;
  /** The request body with audio fields replaced by `{clipId}` refs. */
  params: Record<string, unknown>;
  seed?: number;
  voice?: string;
  ttfaMs?: number | null;
  finishReason?: string;
  usage?: Record<string, number>;
  instrument?: InstrumentRecord;
  recipe?: RecipeRecord;
  /** Conversation turns: who spoke. */
  role?: 'user' | 'assistant';
}

export interface ClipMeta {
  id: string;
  name: string;
  kind: ClipKind;
  created: number;
  /** Seconds. */
  duration: number;
  sampleRate: number;
  mime: string;
  /** 200 max-abs values in [0, 1]. */
  peaks: number[];
  provenance: Provenance;
  /** Ids of the clips this one was made from. */
  sources: string[];
  notes: Note[];
  speakerNames: Record<number, string>;
}

export type DocKind = 'speak' | 'dialogue' | 'conversation' | 'text' | 'interpreter';

export interface DocRecord<T = unknown> {
  id: string;
  kind: DocKind;
  title: string;
  updated: number;
  data: T;
}
