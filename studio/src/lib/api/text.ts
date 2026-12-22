import { postForm, postJson } from './client';
import { toUsage, type Sampling, type Usage } from './audio';
import { sseEvents } from './sse';

export interface TextPart {
  type: 'text';
  text: string;
}

export interface AudioPart {
  type: 'input_audio';
  input_audio: { format: 'wav'; data: string };
}

export type ContentPart = TextPart | AudioPart;

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface TextResult {
  text: string;
  usage?: Usage;
  finishReason?: string;
}

/** Called with each streamed piece and the text so far. */
export type OnDelta = (delta: string, text: string) => void;

export interface TranscribeOptions {
  speakerLabels?: boolean;
  pauses?: boolean;
  /** Words just before the recording. */
  prompt?: string;
  instructions?: string;
  sampling?: Sampling;
}

const EXT: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
};

function audioForm(file: Blob): FormData {
  const form = new FormData();
  form.append('file', file, `audio.${EXT[file.type.split(';')[0]] ?? 'wav'}`);
  return form;
}

function appendFields(form: FormData, fields: Record<string, unknown>) {
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') form.append(k, String(v));
}

export async function transcribe(
  file: Blob,
  opts: TranscribeOptions = {},
  onDelta?: OnDelta,
  signal?: AbortSignal,
): Promise<TextResult> {
  const form = audioForm(file);
  appendFields(form, {
    speaker_labels: !!opts.speakerLabels,
    pauses: !!opts.pauses,
    prompt: opts.prompt,
    instructions: opts.instructions,
    ...opts.sampling,
    response_format: 'json',
    stream: !!onDelta,
  });
  const res = await postForm('/v1/audio/transcriptions', form, signal);
  if (!onDelta) {
    const body = (await res.json()) as { text: string; usage?: unknown };
    return { text: body.text, usage: toUsage(body.usage) ?? undefined };
  }
  type Ev = { type: 'transcript.text.delta'; delta: string } | { type: 'transcript.text.done'; text: string; usage?: unknown };
  let text = '';
  for await (const ev of sseEvents<Ev>(res)) {
    if (ev.type === 'transcript.text.delta') {
      text += ev.delta;
      onDelta(ev.delta, text);
    } else if (ev.type === 'transcript.text.done') {
      return { text: ev.text, usage: toUsage(ev.usage) ?? undefined };
    }
  }
  return { text };
}

/** Speech translation; `language` is the English language name (e.g. "French"). */
export async function translate(file: Blob, language: string, signal?: AbortSignal): Promise<TextResult> {
  const form = audioForm(file);
  appendFields(form, { language, response_format: 'json' });
  const res = await postForm('/v1/audio/translations', form, signal);
  const body = (await res.json()) as { text: string; usage?: unknown };
  return { text: body.text, usage: toUsage(body.usage) ?? undefined };
}

interface Choice {
  delta?: { content?: string };
  message?: { content?: string };
  text?: string;
  finish_reason?: string | null;
}

interface Completion {
  choices: Choice[];
  usage?: unknown;
}

async function textRoute(
  path: '/v1/chat/completions' | '/v1/completions',
  body: Record<string, unknown>,
  piece: (c: Choice) => string | undefined,
  onDelta: OnDelta | undefined,
  signal: AbortSignal | undefined,
): Promise<TextResult> {
  if (!onDelta) {
    const res = await postJson(path, body, signal);
    const out = (await res.json()) as Completion;
    const c = out.choices[0];
    return { text: piece(c) ?? '', usage: toUsage(out.usage) ?? undefined, finishReason: c?.finish_reason ?? undefined };
  }
  const res = await postJson(path, { ...body, stream: true, stream_options: { include_usage: true } }, signal);
  let text = '';
  let finishReason: string | undefined;
  let usage: Usage | undefined;
  for await (const chunk of sseEvents<Completion>(res)) {
    if (chunk.usage) usage = toUsage(chunk.usage) ?? undefined;
    const c = chunk.choices[0];
    if (!c) continue;
    const delta = piece(c);
    if (delta) {
      text += delta;
      onDelta(delta, text);
    }
    if (c.finish_reason) finishReason = c.finish_reason;
  }
  return { text, usage, finishReason };
}

export function chat(
  messages: ChatMessage[],
  opts: { task?: 'chat' | 'caption'; maxTokens?: number; sampling?: Sampling } = {},
  onDelta?: OnDelta,
  signal?: AbortSignal,
): Promise<TextResult> {
  const body: Record<string, unknown> = { messages, ...opts.sampling };
  if (opts.task) body.task = opts.task;
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  return textRoute('/v1/chat/completions', body, (c) => c.delta?.content ?? c.message?.content, onDelta, signal);
}

export function complete(
  prompt: string,
  opts: { maxTokens?: number; sampling?: Sampling } = {},
  onDelta?: OnDelta,
  signal?: AbortSignal,
): Promise<TextResult> {
  const body: Record<string, unknown> = { prompt, ...opts.sampling };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  return textRoute('/v1/completions', body, (c) => c.text, onDelta, signal);
}
