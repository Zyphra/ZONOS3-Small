/**
 * Result checks: "Heard as" transcribes a take and aligns it with its script (WER, or CER for CJK scripts);
 * the caption check describes a generated sound. Both store a note on the clip and run as jobs.
 */
import { chat, transcribe } from './api/text';
import { bytesToBase64 } from './audio/files';
import { runJob } from './jobs.svelte';
import { addNote, clipAudio, getClipMeta } from './store/clips.svelte';
import { stripTags } from './text/tags';
import { align, type Alignment } from './text/wer';

export interface HeardResult {
  text: string;
  align: Alignment;
  noteId: string;
}

/** Transcribes the take (16 kHz, no speaker labels) and aligns it with `script` (tags removed); a `heard` note. */
export function heardAs(clipId: string, script: string): Promise<HeardResult> {
  const name = getClipMeta(clipId)?.name ?? 'take';
  return runJob('transcribe', `Heard as · ${name}`, async (signal) => {
    const file = await clipAudio(clipId, 'analysis');
    const res = await transcribe(file, { speakerLabels: false }, undefined, signal);
    const heard = stripTags(res.text);
    const a = align(stripTags(script), heard);
    const note = await addNote(clipId, {
      kind: 'heard',
      text: heard,
      params: { script, rate: a.rate, unit: a.unit, errors: a.errors, refLen: a.refLen },
    });
    return { text: heard, align: a, noteId: note.id };
  });
}

/** Captions a generated sound (chat task 'caption', temperature 0, 60 tokens); a `caption` note. */
export function captionCheck(clipId: string): Promise<{ text: string; noteId: string }> {
  const name = getClipMeta(clipId)?.name ?? 'sound';
  return runJob('chat', `Caption · ${name}`, async (signal) => {
    const file = await clipAudio(clipId, 'analysis');
    const data = bytesToBase64(await file.arrayBuffer());
    const res = await chat(
      [{ role: 'user', content: [{ type: 'input_audio', input_audio: { format: 'wav', data } }] }],
      { task: 'caption', maxTokens: 60, sampling: { temperature: 0 } },
      undefined,
      signal,
    );
    const text = res.text.trim();
    const note = await addNote(clipId, { kind: 'caption', text, params: { task: 'caption', max_tokens: 60, temperature: 0 } });
    return { text, noteId: note.id };
  });
}
