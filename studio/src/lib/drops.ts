/**
 * Drop-matrix effects: what a material dropped on each target becomes. Workspaces call these from their
 * `droptarget` onDrop and apply the value; model calls run as jobs and are recorded as instrument runs.
 */
import { runJob } from './jobs.svelte';
import { describeClip, matchDelivery, transcribeClip } from './flows/notes';
import { clipMeta, textRows, transcriptRows } from './flows/open';
import type { Material } from './material.svelte';
import { hasPause, stripTags } from './text/tags';

type ClipMaterial = Extract<Material, { kind: 'clip' }>;

async function transcript(m: ClipMaterial, speakerLabels: boolean, pauses: boolean): Promise<string> {
  const meta = await clipMeta(m.clipId);
  const note = await runJob('transcribe', `Transcribe · ${meta.name}`, (signal) =>
    transcribeClip(
      m.clipId,
      { speakerLabels, pauses, region: m.region, record: { instrument: 'transcribe', options: { speakerLabels, pauses }, input: { clipId: m.clipId } } },
      undefined,
      signal,
    ),
  );
  return note.text;
}

/** Speak script ("Transcribe into the script"): a clip's transcript with pause marks (no speaker tags), or the text. */
export async function dropToScript(m: Material): Promise<{ text: string; pauses: boolean }> {
  const text = m.kind === 'clip' ? stripTags(await transcript(m, false, true), { keepPauses: true }) : m.text;
  return { text, pauses: hasPause(text) };
}

/** Speak instructions ("Match this delivery"): the Match delivery answer for a clip, or the text. */
export async function dropToInstructions(m: Material): Promise<string> {
  if (m.kind === 'text') return m.text;
  const meta = await clipMeta(m.clipId);
  return runJob('chat', `Match delivery · ${meta.name}`, (signal) =>
    matchDelivery(m.clipId, signal, { region: m.region, record: { instrument: 'match-delivery', options: {}, input: { clipId: m.clipId } } }),
  );
}

/**
 * Dialogue lines ("Add as lines"): a clip's speaker-labelled transcript, one row per segment named "Speaker k"; text
 * through `parseScript`, else one row per sentence for "Speaker 1".
 */
export async function dropToDialogueRows(m: Material): Promise<{ name: string; text: string }[]> {
  if (m.kind === 'text') return textRows(m.text);
  return transcriptRows(await transcript(m, true, false));
}

/** Sound prompt ("Describe into the prompt"): a clip's caption, or the text. */
export async function dropToSoundPrompt(m: Material): Promise<string> {
  if (m.kind === 'text') return m.text;
  const meta = await clipMeta(m.clipId);
  const note = await runJob('chat', `Describe · ${meta.name}`, (signal) =>
    describeClip(m.clipId, m.region, signal, { instrument: 'describe', options: {}, input: { clipId: m.clipId } }),
  );
  return note.text;
}

/** Text editor ("Transcribe here"): a clip's transcript without labels, or the text. */
export async function dropToTextEditor(m: Material): Promise<string> {
  return m.kind === 'clip' ? stripTags(await transcript(m, false, false)) : m.text;
}
