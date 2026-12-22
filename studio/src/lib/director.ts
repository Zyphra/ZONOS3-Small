/** Director's notes: high-level feedback chips that append a sentence to a take's instructions. */

export const NOTE_TEXT: Record<string, string> = {
  Warmer: 'Warmer, friendlier delivery.',
  Slower: 'Speak more slowly.',
  Faster: 'Speak faster.',
  'More energy': 'More energy and enthusiasm.',
  Calmer: 'Calmer, more relaxed delivery.',
  Whisper: 'Whisper, close to the mic.',
};

export const NOTE_CHIPS = Object.keys(NOTE_TEXT);
export const MAX_NOTE_CHARS = 200;
export const MAX_INSTRUCTIONS = 4096;

/** The sentence a note adds: a chip's text, or free text capped at 200 chars with a final period. */
export function noteText(note: string): string {
  const chip = NOTE_TEXT[note];
  if (chip) return chip;
  const t = note.trim().slice(0, MAX_NOTE_CHARS).trim();
  if (!t) return '';
  return /[.!?。！？]$/.test(t) ? t : `${t}.`;
}

/** `instructions` plus the note's sentence, or null when the result would exceed 4096 chars. */
export function withNote(instructions: string, note: string): string | null {
  const out = `${instructions.trim()} ${noteText(note)}`.trim();
  return out.length > MAX_INSTRUCTIONS ? null : out;
}
