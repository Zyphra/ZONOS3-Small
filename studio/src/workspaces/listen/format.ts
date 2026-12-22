/** Listen's pure helpers: transcript and notes exports, the Ask thread's messages, and time labels. */
import type { ChatMessage, ContentPart } from '../../lib/api/text';
import { stripTags } from '../../lib/text/tags';
import type { Note, NoteKind, Region } from '../../lib/store/types';
import { segments, segmentText } from '../../lib/text/transcript';

export type ListenTab = 'transcribe' | 'translate' | 'describe' | 'ask' | 'notes';

export const TABS: { id: ListenTab; label: string }[] = [
  { id: 'transcribe', label: 'Transcribe' },
  { id: 'translate', label: 'Translate' },
  { id: 'describe', label: 'Describe' },
  { id: 'ask', label: 'Ask' },
  { id: 'notes', label: 'Notes' },
];

export const isTab = (v: unknown): v is ListenTab => TABS.some((t) => t.id === v);

/** A time on the clip: "1:45" (or "0:02.1" with tenths, for short clips). */
export function clock(t: number, tenths = false): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  const ss = tenths ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0');
  return `${m}:${ss}`;
}

const KIND_TITLE: Record<NoteKind, string> = {
  transcript: 'Transcript',
  translation: 'Translation',
  caption: 'Description',
  answer: 'Answer',
  summary: 'Summary',
  actions: 'Action items',
  heard: 'Heard as',
};

/** A note's caption: "Translation · French · region 0:30–1:45". */
export function noteTitle(n: Note): string {
  const parts = [KIND_TITLE[n.kind]];
  if (n.kind === 'translation' && typeof n.params.language === 'string') parts.push(n.params.language);
  const r = n.params.region as Region | undefined;
  if (r && typeof r.start === 'number' && typeof r.end === 'number') parts.push(`region ${clock(r.start, r.end < 60)}–${clock(r.end, r.end < 60)}`);
  return parts.join(' · ');
}

/** Transcript rows: one per speaker segment, named from `names` ("Speaker k" otherwise), pause tags dropped. */
export function transcriptRows(text: string, names: Record<number, string> = {}): { name: string | null; text: string }[] {
  return segments(text)
    .map((s) => ({ name: s.speaker == null ? null : (names[s.speaker] ?? `Speaker ${s.speaker}`), text: segmentText(s, false) }))
    .filter((r) => r.text);
}

/** A transcript as plain text: "Name: line" paragraphs when it has speakers, else the text without tags. */
export function transcriptPlain(text: string, names: Record<number, string> = {}): string {
  const rows = transcriptRows(text, names);
  if (!rows.some((r) => r.name)) return stripTags(text).replace(/\s+/g, ' ').trim();
  return rows.map((r) => (r.name ? `${r.name}: ${r.text}` : r.text)).join('\n\n');
}

function transcriptMdBody(text: string, names: Record<number, string>): string {
  const rows = transcriptRows(text, names);
  if (!rows.some((r) => r.name)) return stripTags(text).replace(/\s+/g, ' ').trim();
  return rows.map((r) => (r.name ? `**${r.name}:** ${r.text}` : r.text)).join('\n\n');
}

/** A transcript as Markdown: a title, then bold speaker names. */
export function transcriptMarkdown(title: string, text: string, names: Record<number, string> = {}): string {
  return `# ${title}\n\n${transcriptMdBody(text, names)}\n`;
}

/** Meeting notes as Markdown: Summary, Action items and Transcript (the sections present), then the caveat. */
export function notesMarkdown(
  title: string,
  notes: { summary?: string; actions?: string; transcript?: string },
  names: Record<number, string> = {},
): string {
  const parts = [`# Meeting notes · ${title}`];
  if (notes.summary) parts.push(`## Summary\n\n${notes.summary.trim()}`);
  if (notes.actions) parts.push(`## Action items\n\n${notes.actions.trim()}`);
  if (notes.transcript) parts.push(`## Transcript\n\n${transcriptMdBody(notes.transcript, names)}`);
  parts.push('_Written by the model: check it against the recording._');
  return `${parts.join('\n\n')}\n`;
}

/** An answered turn of an Ask thread. */
export interface AnsweredTurn {
  question: string;
  answer: string;
}

/**
 * The messages for the next question of an Ask thread: the first user message carries the audio and the first
 * question; answers are assistant turns; follow-ups are text-only user turns.
 */
export function threadMessages(audio: ContentPart, answered: AnsweredTurn[], question: string): ChatMessage[] {
  const qs = [...answered.map((t) => t.question), question];
  const out: ChatMessage[] = [{ role: 'user', content: [audio, { type: 'text', text: qs[0] }] }];
  answered.forEach((t, i) => {
    out.push({ role: 'assistant', content: t.answer });
    out.push({ role: 'user', content: qs[i + 1] });
  });
  return out;
}
