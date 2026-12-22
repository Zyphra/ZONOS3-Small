/**
 * Text-from-audio flows: one model request each, stored as a note on the clip. No UI and no job: callers run them
 * through `runJob` (the instrument registry does). `record` is the instrument provenance written to
 * `note.params.instrument` when the flow runs through the registry.
 */
import { bytesToBase64 } from '../audio/files';
import { chat, transcribe, translate, type ChatMessage, type OnDelta } from '../api/text';
import { addNote, clipAudio } from '../store/clips.svelte';
import type { InstrumentRecord, Note, NoteKind, Region } from '../store/types';

/** The question Match delivery asks (a caption of speech is poor; this answer reads as TTS instructions). */
export const DELIVERY_QUESTION = "Describe the speaker's voice and delivery: age, gender, pace, emotion.";
export const SUMMARY_QUESTION = 'Summarize this recording in 3 bullet points.';
export const ACTIONS_QUESTION = 'List the action items, one per line.';

/** Ask preset chips: the four Listen → Ask presets plus the summary question. */
export const QUESTION_PRESETS = [
  DELIVERY_QUESTION,
  'What sounds do you hear?',
  'Summarize what is said in one sentence.',
  'What language is spoken?',
  SUMMARY_QUESTION,
];

/** The note kind an answer is stored as: the meeting-notes questions give `summary` and `actions` notes. */
export function answerKind(question: string): NoteKind {
  if (question === SUMMARY_QUESTION) return 'summary';
  if (question === ACTIONS_QUESTION) return 'actions';
  return 'answer';
}

function baseParams(route: string, region: Region | undefined, record: InstrumentRecord | undefined): Record<string, unknown> {
  const p: Record<string, unknown> = { route };
  if (region) p.region = region;
  if (record) p.instrument = record;
  return p;
}

/** A user message with the clip's audio (16 kHz WAV, base64) and an optional text part. */
export async function audioMessage(clipId: string, text?: string, region?: Region): Promise<ChatMessage> {
  const blob = await clipAudio(clipId, 'analysis', region);
  const data = bytesToBase64(await blob.arrayBuffer());
  const content: ChatMessage['content'] = [{ type: 'input_audio', input_audio: { format: 'wav', data } }];
  if (text) content.push({ type: 'text', text });
  return { role: 'user', content };
}

export interface TranscribeClipOptions {
  speakerLabels: boolean;
  pauses: boolean;
  region?: Region;
  /** Words just before the recording. */
  prompt?: string;
  instructions?: string;
  record?: InstrumentRecord;
}

/** Transcribes a clip (streaming when `onDelta` is given) → `transcript` note. */
export async function transcribeClip(clipId: string, opts: TranscribeClipOptions, onDelta?: OnDelta, signal?: AbortSignal): Promise<Note> {
  const file = await clipAudio(clipId, 'analysis', opts.region);
  const res = await transcribe(
    file,
    { speakerLabels: opts.speakerLabels, pauses: opts.pauses, prompt: opts.prompt, instructions: opts.instructions },
    onDelta,
    signal,
  );
  const params = baseParams('/v1/audio/transcriptions', opts.region, opts.record);
  params.speakerLabels = opts.speakerLabels;
  params.pauses = opts.pauses;
  if (opts.prompt) params.prompt = opts.prompt;
  if (opts.instructions) params.instructions = opts.instructions;
  return addNote(clipId, { kind: 'transcript', text: res.text.trim(), params });
}

/** Whether a transcript note was made with speaker labels on. */
export const isLabelled = (n: Note): boolean => n.kind === 'transcript' && n.params.speakerLabels === true;

/** Translates a clip's speech into `language` (English name) → `translation` note. */
export async function translateClip(clipId: string, language: string, region?: Region, signal?: AbortSignal, record?: InstrumentRecord): Promise<Note> {
  const file = await clipAudio(clipId, 'analysis', region);
  const res = await translate(file, language, signal);
  const params = baseParams('/v1/audio/translations', region, record);
  params.language = language;
  return addNote(clipId, { kind: 'translation', text: res.text.trim(), params });
}

/** Captions a clip (chat task `caption`) → `caption` note. */
export async function describeClip(
  clipId: string,
  region?: Region,
  signal?: AbortSignal,
  record?: InstrumentRecord,
  maxTokens = 120,
): Promise<Note> {
  const msg = await audioMessage(clipId, undefined, region);
  const res = await chat([msg], { task: 'caption', maxTokens, sampling: { temperature: 0 } }, undefined, signal);
  const params = baseParams('/v1/chat/completions', region, record);
  Object.assign(params, { task: 'caption', max_tokens: maxTokens, temperature: 0 });
  return addNote(clipId, { kind: 'caption', text: res.text.trim(), params });
}

/** Asks a question about a clip → `answer` note (`summary`/`actions` for the meeting-notes questions). */
export async function askClip(
  clipId: string,
  question: string,
  onDelta?: OnDelta,
  signal?: AbortSignal,
  opts: { region?: Region; record?: InstrumentRecord } = {},
): Promise<Note> {
  const msg = await audioMessage(clipId, question, opts.region);
  const res = await chat([msg], { maxTokens: 300, sampling: { temperature: 0 } }, onDelta, signal);
  const params = baseParams('/v1/chat/completions', opts.region, opts.record);
  Object.assign(params, { max_tokens: 300, temperature: 0 });
  return addNote(clipId, { kind: answerKind(question), text: res.text.trim(), params, question });
}

/** Describes the speaker's voice and delivery (usable as TTS instructions); stored as an `answer` note. */
export async function matchDelivery(clipId: string, signal?: AbortSignal, opts: { region?: Region; record?: InstrumentRecord } = {}): Promise<string> {
  const msg = await audioMessage(clipId, DELIVERY_QUESTION, opts.region);
  const res = await chat([msg], { maxTokens: 80, sampling: { temperature: 0 } }, undefined, signal);
  const text = res.text.trim();
  const params = baseParams('/v1/chat/completions', opts.region, opts.record);
  Object.assign(params, { max_tokens: 80, temperature: 0 });
  await addNote(clipId, { kind: 'answer', text, params, question: DELIVERY_QUESTION });
  return text;
}
