/**
 * "Open" flows: they prepare another workspace (handoff intent or a new Dialogue doc) and navigate there. Model
 * calls they need first run as their own jobs.
 */
import { go } from '../../app/nav';
import { createDialogue, linesFromScript } from '../dialogue';
import { openSound, openSpeak } from '../handoff.svelte';
import { runJob } from '../jobs.svelte';
import { splitSentences } from '../sentences';
import { getClipMeta, newestNote } from '../store/clips.svelte';
import { getClip } from '../store/db';
import type { ClipMeta, InstrumentRecord, Note, Region } from '../store/types';
import { hasPause, stripTags } from '../text/tags';
import { parseScript } from '../text/script';
import { segments, segmentText } from '../text/transcript';
import { describeClip, isLabelled, transcribeClip } from './notes';

export async function clipMeta(clipId: string): Promise<ClipMeta> {
  const meta = getClipMeta(clipId) ?? (await getClip(clipId));
  if (!meta) throw new Error('That clip no longer exists');
  return meta;
}

/** Speaker-labelled rows of a transcript: one per segment, named "Speaker k" (or `names[k]`), pause tags kept. */
export function transcriptRows(text: string, names: Record<number, string> = {}): { name: string; text: string }[] {
  return segments(text)
    .map((s) => {
      const k = s.speaker ?? 1;
      return { name: names[k] ?? `Speaker ${k}`, text: segmentText(s, true) };
    })
    .filter((r) => r.text);
}

/** Rows for pasted or selected text: `Name:` / `[speaker:k]` lines, else one row per sentence for "Speaker 1". */
export function textRows(text: string, names: Record<number, string> = {}): { name: string; text: string }[] {
  const parsed = parseScript(text);
  if (parsed.length) return parsed.map((l) => ({ name: l.speakerIndex != null ? (names[l.speakerIndex] ?? l.name) : l.name, text: l.text }));
  return splitSentences(text).map((s) => ({ name: 'Speaker 1', text: s }));
}

function title(text: string): string {
  const t = stripTags(text).replace(/\s+/g, ' ').trim();
  return t.length > 40 ? `${t.slice(0, 40).trimEnd()}…` : t;
}

/**
 * Re-speak (Listen → Re-speak): from the newest speaker-labelled transcript (made first when there is none or a region
 * is given). One speaker opens Speak with the clip as the voice and a pause-marked transcript as the script (the model
 * marks pauses only without speaker labels); several create a Dialogue doc with one line per segment.
 */
export async function respeak(clipId: string, region?: Region, record?: InstrumentRecord): Promise<void> {
  const meta = await clipMeta(clipId);
  let note: Note | undefined = region ? undefined : meta.notes.filter(isLabelled).sort((a, b) => b.created - a.created)[0];
  note ??= await runJob('transcribe', `Transcribe · ${meta.name}`, (signal) =>
    transcribeClip(clipId, { speakerLabels: true, pauses: false, region, record }, undefined, signal),
  );
  const text = note.text;
  const speakers = new Set(segments(text).map((s) => s.speaker ?? 1));
  if (speakers.size <= 1) {
    const marked = await runJob('transcribe', `Transcribe · ${meta.name}`, (signal) =>
      transcribeClip(clipId, { speakerLabels: false, pauses: true, region, record }, undefined, signal),
    );
    const script = stripTags(marked.text, { keepPauses: true });
    openSpeak({ script, pauses: hasPause(script), voiceRefs: [{ kind: 'clip', clipId, start: region?.start, end: region?.end }] });
    return;
  }
  const rows = transcriptRows(text, meta.speakerNames);
  const { cast, lines } = linesFromScript(rows);
  const id = await createDialogue(meta.name, { cast, lines, pauses: hasPause(text) });
  go(`/dialogue/${id}`);
}

/** Sound like this: the newest caption (made first when missing) becomes Sound's Generate prompt. */
export async function soundLike(clipId: string, region?: Region, record?: InstrumentRecord): Promise<void> {
  const meta = await clipMeta(clipId);
  const note =
    (!region && newestNote(meta, 'caption')) ||
    (await runJob('chat', `Describe · ${meta.name}`, (signal) => describeClip(clipId, region, signal, record)));
  openSound({ tab: 'generate', prompt: note.text });
}

/** Send to Dialogue: a new Dialogue doc from text (see `textRows`); resolves to its id after navigating to it. */
export async function toDialogue(text: string, sourceClipId?: string): Promise<string> {
  const names = sourceClipId ? (getClipMeta(sourceClipId)?.speakerNames ?? {}) : {};
  const rows = textRows(text, names);
  const { cast, lines } = linesFromScript(rows);
  const id = await createDialogue(title(text), { cast, lines, pauses: hasPause(text) });
  go(`/dialogue/${id}`);
  return id;
}
