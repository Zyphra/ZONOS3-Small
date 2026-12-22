/**
 * The Then… strip: up to 4 next steps for a result, from a fixed table (never a model call).
 */
import type { InstrumentId } from './instruments';
import type { Material } from './material.svelte';
import { getClipMeta } from './store/clips.svelte';
import type { ClipKind, NoteKind } from './store/types';

const CLIP_THEN: Record<ClipKind, InstrumentId[]> = {
  speech: ['speak-translation', 'continue', 'make-voice', 'transcribe'],
  sound: ['continue', 'describe', 'sound-like'],
  continuation: ['continue', 'describe', 'sound-like'],
  stitch: ['continue', 'describe', 'sound-like'],
  recording: ['transcribe', 'translate', 'make-voice', 'describe'],
  upload: ['transcribe', 'translate', 'make-voice', 'describe'],
  turn: ['transcribe', 'make-voice'],
  dialogue: ['transcribe', 'speak-translation'],
};

/** `continuation`: an accepted Text continuation. */
export type TextResultKind = NoteKind | 'continuation';

const TEXT_THEN: Record<TextResultKind, InstrumentId[]> = {
  transcript: ['respeak', 'speak-in', 'to-dialogue', 'copy'],
  translation: ['speak-original', 'speak-in', 'copy'],
  caption: ['sound-prompt', 'copy'],
  answer: ['speak', 'copy'],
  summary: ['speak', 'copy'],
  actions: ['speak', 'copy'],
  heard: [],
  continuation: ['speak-in', 'to-dialogue', 'open-in-speak'],
};

/** The result kind of text material: `noteKind` when given, else its source note's kind, else an answer. */
function textKind(m: Extract<Material, { kind: 'text' }>, noteKind?: TextResultKind): TextResultKind {
  if (noteKind) return noteKind;
  const src = m.source;
  if (src?.clipId && src.noteId) {
    const note = getClipMeta(src.clipId)?.notes.find((n) => n.id === src.noteId);
    if (note) return note.kind;
  }
  return 'answer';
}

/** The Then… instruments for a result, per the Then… table. */
export function thenFor(material: Material, noteKind?: TextResultKind): InstrumentId[] {
  if (material.kind === 'clip') {
    const kind = getClipMeta(material.clipId)?.kind;
    return kind ? CLIP_THEN[kind] : [];
  }
  const ids = TEXT_THEN[textKind(material, noteKind)];
  return material.source?.clipId ? ids : ids.filter((id) => id !== 'respeak' && id !== 'speak-original');
}

/** The material an instrument of the strip acts on: a note's clip for clip instruments (Re-speak on a transcript). */
export function thenMaterial(accepts: 'clip' | 'text', material: Material): Material | null {
  if (accepts === material.kind) return material;
  if (accepts === 'clip' && material.kind === 'text' && material.source?.clipId) return { kind: 'clip', clipId: material.source.clipId };
  return null;
}

/** The strip's label for an instrument: `sound-like` reads "More like this" on sound results. */
export function thenLabel(id: InstrumentId, label: string, material: Material): string {
  if (id !== 'sound-like' || material.kind !== 'clip') return label;
  const kind = getClipMeta(material.clipId)?.kind;
  return kind === 'sound' || kind === 'continuation' || kind === 'stitch' ? 'More like this' : label;
}
