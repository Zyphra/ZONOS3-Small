/**
 * Listen's session state and task runners. Everything lives at module level so a running task, its streamed text,
 * the region and the Ask thread survive switching tabs and workspaces. Results are notes on the clip.
 */
import { isAbort } from '../../lib/api/client';
import { chat, type AudioPart } from '../../lib/api/text';
import { reportError } from '../../lib/errors';
import { audioMessage, describeClip, transcribeClip, translateClip, askClip, ACTIONS_QUESTION, SUMMARY_QUESTION } from '../../lib/flows/notes';
import { runJob } from '../../lib/jobs.svelte';
import { BUILTIN_RECIPES, runRecipe } from '../../lib/recipes';
import { runInCard } from '../../lib/results.svelte';
import { addNote, getClipMeta, updateClip } from '../../lib/store/clips.svelte';
import type { Region } from '../../lib/store/types';
import { threadMessages } from './format';

export type Task = 'transcribe' | 'translate' | 'describe' | 'ask' | 'notes' | 'speak';

export interface AskTurn {
  id: number;
  question: string;
  answer: string;
  noteId?: string;
  state: 'streaming' | 'done';
}

export interface AskThread {
  /** The region the thread's audio was taken from. */
  region: Region | null;
  turns: AskTurn[];
}

export const listen = $state({
  /** The clip shown when the route names none. */
  clipId: null as string | null,
  regions: {} as Record<string, Region | null>,
  transcribe: { speakerLabels: true, pauses: false, context: '', instructions: '' },
  /** `<task>:<clipId>` → streamed text so far, while that task runs. */
  running: {} as Record<string, string>,
  threads: {} as Record<string, AskThread>,
  /** The Ask composer's text per clip. */
  drafts: {} as Record<string, string>,
});

/** The audio part of each thread (16 kHz WAV, base64), made once per thread. */
const threadAudio = new WeakMap<AskThread, AudioPart>();
let turnId = 1;

const key = (task: Task, clipId: string) => `${task}:${clipId}`;
const nameOf = (clipId: string) => getClipMeta(clipId)?.name ?? 'Clip';
const regionOf = (clipId: string): Region | undefined => listen.regions[clipId] ?? undefined;

export function isRunning(task: Task, clipId: string): boolean {
  return key(task, clipId) in listen.running;
}

export function liveText(task: Task, clipId: string): string | undefined {
  return listen.running[key(task, clipId)];
}

/** Runs `fn` as task `task` on a clip (one at a time per task and clip); errors toast with Retry. */
async function track(task: Task, clipId: string, fn: (onText: (t: string) => void) => Promise<unknown>, retry: () => void): Promise<void> {
  const k = key(task, clipId);
  if (k in listen.running) return;
  listen.running[k] = '';
  try {
    await fn((t) => {
      if (k in listen.running) listen.running[k] = t;
    });
  } catch (err) {
    reportError(err, retry);
  } finally {
    delete listen.running[k];
  }
}

export function runTranscribe(clipId: string): Promise<void> {
  const o = listen.transcribe;
  const opts = {
    speakerLabels: o.speakerLabels,
    pauses: o.pauses,
    region: regionOf(clipId),
    prompt: o.context.trim() || undefined,
    instructions: o.instructions.trim() || undefined,
  };
  return track(
    'transcribe',
    clipId,
    (onText) => runJob('transcribe', `Transcribe · ${nameOf(clipId)}`, (signal) => transcribeClip(clipId, opts, (_d, t) => onText(t), signal)),
    () => void runTranscribe(clipId),
  );
}

export function runTranslate(clipId: string, language: string): Promise<void> {
  const region = regionOf(clipId);
  return track(
    'translate',
    clipId,
    () => runJob('translate', `Translate · ${nameOf(clipId)}`, (signal) => translateClip(clipId, language, region, signal)),
    () => void runTranslate(clipId, language),
  );
}

export function runDescribe(clipId: string): Promise<void> {
  const region = regionOf(clipId);
  return track(
    'describe',
    clipId,
    () => runJob('chat', `Describe · ${nameOf(clipId)}`, (signal) => describeClip(clipId, region, signal)),
    () => void runDescribe(clipId),
  );
}

/** "Speak it in the original voice": the built-in recipe translate-voice in a ResultCard (it plays as it arrives). */
export async function runSpeakTranslation(clipId: string, language: string, anchor: HTMLElement | null): Promise<void> {
  const recipe = BUILTIN_RECIPES.find((r) => r.id === 'translate-voice');
  if (!recipe) return;
  const k = key('speak', clipId);
  if (k in listen.running) return;
  listen.running[k] = '';
  try {
    await runInCard(
      recipe.label,
      nameOf(clipId),
      anchor,
      async (ctx) => {
        const out = await runRecipe(recipe, clipId, { language }, ctx.signal, { onText: ctx.onText, onChunk: ctx.onChunk });
        return out[out.length - 1] ?? { kind: 'navigated' };
      },
      () => void runSpeakTranslation(clipId, language, anchor),
    );
  } finally {
    delete listen.running[k];
  }
}

/**
 * Meeting notes: the built-in recipe meeting-notes (transcript with speaker labels, summary, action items). With a
 * region the same three steps run on the region through the flows.
 */
export function runNotes(clipId: string): Promise<void> {
  const region = regionOf(clipId);
  const name = nameOf(clipId);
  return track(
    'notes',
    clipId,
    async () => {
      if (!region) {
        const recipe = BUILTIN_RECIPES.find((r) => r.id === 'meeting-notes');
        if (recipe) await runRecipe(recipe, clipId);
        return;
      }
      await runJob('transcribe', `Transcribe · ${name}`, (signal) => transcribeClip(clipId, { speakerLabels: true, pauses: false, region }, undefined, signal));
      await runJob('chat', `Summary · ${name}`, (signal) => askClip(clipId, SUMMARY_QUESTION, undefined, signal, { region }));
      await runJob('chat', `Action items · ${name}`, (signal) => askClip(clipId, ACTIONS_QUESTION, undefined, signal, { region }));
    },
    () => void runNotes(clipId),
  );
}

/**
 * Asks a question in the clip's thread (created on the first question, with the current region): the first carries
 * the audio, follow-ups are text; `temperature 0`, up to 300 tokens, streamed. Each answer becomes an `answer` note
 * with its question.
 */
export async function askInThread(clipId: string, question: string): Promise<void> {
  const q = question.trim();
  if (!q || isRunning('ask', clipId)) return;
  listen.threads[clipId] ??= { region: listen.regions[clipId] ?? null, turns: [] };
  const thread = listen.threads[clipId];
  const answered = thread.turns.filter((t) => t.state === 'done').map((t) => ({ question: t.question, answer: t.answer }));
  thread.turns.push({ id: turnId++, question: q, answer: '', state: 'streaming' });
  const turn = thread.turns[thread.turns.length - 1];
  const k = key('ask', clipId);
  listen.running[k] = '';
  try {
    const note = await runJob('chat', `Ask · ${nameOf(clipId)}`, async (signal) => {
      let audio = threadAudio.get(thread);
      if (!audio) {
        const msg = await audioMessage(clipId, undefined, thread.region ?? undefined);
        const part = Array.isArray(msg.content) ? msg.content[0] : undefined;
        if (part?.type !== 'input_audio') throw new Error('Could not read the clip’s audio');
        audio = part;
        threadAudio.set(thread, audio);
      }
      const res = await chat(
        threadMessages(audio, answered, q),
        { maxTokens: 300, sampling: { temperature: 0 } },
        (_d, text) => (turn.answer = text),
        signal,
      );
      const params: Record<string, unknown> = { route: '/v1/chat/completions', max_tokens: 300, temperature: 0 };
      if (thread.region) params.region = $state.snapshot(thread.region);
      if (answered.length) params.followUp = answered.length;
      return addNote(clipId, { kind: 'answer', text: res.text.trim(), params, question: q });
    });
    turn.answer = note.text;
    turn.noteId = note.id;
    turn.state = 'done';
  } catch (err) {
    const i = thread.turns.indexOf(turn);
    if (i >= 0) thread.turns.splice(i, 1);
    if (!isAbort(err)) {
      listen.drafts[clipId] ||= q;
      reportError(err, () => void askInThread(clipId, q));
    }
  } finally {
    delete listen.running[k];
  }
}

/** Sends the Ask composer's text for a clip. */
export function sendDraft(clipId: string): Promise<void> {
  const q = listen.drafts[clipId] ?? '';
  listen.drafts[clipId] = '';
  return askInThread(clipId, q);
}

/** Renames speaker k of a clip's transcripts (stored in the clip's `speakerNames`). */
export function renameSpeaker(clipId: string, k: number, name: string): void {
  const meta = getClipMeta(clipId);
  if (!meta) return;
  updateClip(clipId, { speakerNames: { ...$state.snapshot(meta.speakerNames), [k]: name } }).catch((err) => reportError(err));
}
