/**
 * The instrument registry: every capability declared once with typed input (clip or text material) and output. All
 * surfaces (clip menu, selection toolbar, palette, Then… strips, drops, recipes) offer these, in this order.
 * `invoke()` is the single UI entry point; `runInstrument()` runs one without UI.
 */
import {
  AudioWaveform,
  Captions,
  Copy,
  Drama,
  Globe,
  Languages,
  MessageCircleQuestionMark,
  MessagesSquare,
  PenLine,
  Repeat,
  ScanText,
  SquarePen,
  StepForward,
  Undo2,
  UserRound,
  UserRoundPlus,
  Volume2,
  Speech,
  Sparkles,
} from '@lucide/svelte';
import type { Component } from 'svelte';
import { go } from '../app/nav';
import type { VoiceRef } from './api/voice-ref';
import { reportError } from './errors';
import { askClip, describeClip, matchDelivery, transcribeClip, translateClip } from './flows/notes';
import { clipMeta, respeak, soundLike, toDialogue } from './flows/open';
import { continueClip, speakSettings, speakText } from './flows/speak';
import { openListen, openNewVoice, openSpeak, openSound, openText } from './handoff.svelte';
import { runJob, type JobKind } from './jobs.svelte';
import type { Material } from './material.svelte';
import { BUILTIN_RECIPES, runRecipe } from './recipes';
import { ask, runInCard, type AskAnswer } from './results.svelte';
import { getClipMeta } from './store/clips.svelte';
import { prefs } from './store/prefs.svelte';
import type { InstrumentInput, InstrumentRecord, NoteKind, Region } from './store/types';
import { toast } from './toasts.svelte';

export type InstrumentId =
  | 'transcribe'
  | 'translate'
  | 'describe'
  | 'ask'
  | 'speak-translation'
  | 'continue'
  | 'sound-like'
  | 'match-delivery'
  | 'use-as-voice'
  | 'make-voice'
  | 'respeak'
  | 'speak'
  | 'speak-in'
  | 'speak-original'
  | 'open-in-speak'
  | 'sound-prompt'
  | 'write-on'
  | 'to-dialogue'
  | 'copy';

export type InstrumentResult = { kind: 'clip'; clipId: string } | { kind: 'note'; clipId: string; noteId: string } | { kind: 'text'; text: string } | { kind: 'navigated' };

/** A run's abort signal, plus optional streaming hooks (text so far; PCM at 44.1 kHz). */
export interface InstrumentCtx {
  signal: AbortSignal;
  onText?: (text: string) => void;
  onChunk?: (pcm: Float32Array) => void;
}

export interface Instrument {
  id: InstrumentId;
  label: string;
  icon: Component<{ size?: number; strokeWidth?: number }>;
  hue: string;
  accepts: 'clip' | 'text';
  asks?: 'language' | 'question' | 'voice' | 'seconds';
  effect: 'run' | 'open';
  /** The job kind `runInstrument` runs it as; absent when `run` manages its own jobs (open flows, recipes). */
  job?: JobKind;
  run(m: Material, opts: Record<string, unknown>, ctx: InstrumentCtx): Promise<InstrumentResult>;
}

/** The option key an `asks` fills in (also the key recipes re-ask). */
export const ASK_KEY = { language: 'language', question: 'question', voice: 'voice', seconds: 'seconds' } as const;

export const DEFAULT_CONTINUE_SECONDS = 8;

/** The Listen tab that shows each note kind. */
const NOTE_TAB: Record<NoteKind, 'transcribe' | 'translate' | 'describe' | 'ask' | 'notes'> = {
  transcript: 'transcribe',
  translation: 'translate',
  caption: 'describe',
  answer: 'ask',
  summary: 'notes',
  actions: 'notes',
  heard: 'transcribe',
};

function clipOf(m: Material): { clipId: string; region?: Region } {
  if (m.kind !== 'clip') throw new Error('This instrument needs a clip');
  return { clipId: m.clipId, region: m.region };
}

function textOf(m: Material): string {
  if (m.kind !== 'text') throw new Error('This instrument needs text');
  return m.text;
}

/** What a run consumed, for provenance: the clip, the clip's note, or the text. */
export function inputOf(m: Material): InstrumentInput {
  if (m.kind === 'clip') return { clipId: m.clipId };
  if (m.source?.clipId && m.source.noteId) return { clipId: m.source.clipId, noteId: m.source.noteId };
  return { text: m.text };
}

function record(id: InstrumentId, m: Material, opts: Record<string, unknown>): InstrumentRecord {
  const options: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(opts)) if (v !== undefined) options[k] = v;
  if (m.kind === 'clip' && m.region) options.region = m.region;
  return { instrument: id, options, input: inputOf(m) };
}

const noteResult = (clipId: string, noteId: string): InstrumentResult => ({ kind: 'note', clipId, noteId });

/** Sources of a clip made from text material: the text's source clip, if any. */
const textSources = (m: Material): string[] => (m.kind === 'text' && m.source?.clipId ? [m.source.clipId] : []);

/** "<clip name> · <Language>" when the text is a translation note, so translated speech is named after its clip. */
function translatedName(m: Material): string | undefined {
  if (m.kind !== 'text' || !m.source?.clipId || !m.source.noteId) return undefined;
  const meta = getClipMeta(m.source.clipId);
  const note = meta?.notes.find((n) => n.id === m.source?.noteId);
  if (!meta || note?.kind !== 'translation' || typeof note.params.language !== 'string') return undefined;
  return `${meta.name} · ${note.params.language}`;
}

async function speakWith(id: InstrumentId, m: Material, opts: Record<string, unknown>, voiceRefs: VoiceRef[], instructions: string, ctx: InstrumentCtx): Promise<InstrumentResult> {
  const clip = await speakText(
    textOf(m),
    { voiceRefs, instructions, variation: 'balanced', name: translatedName(m), sources: textSources(m), record: record(id, m, opts) },
    ctx.onChunk,
    ctx.signal,
  );
  return { kind: 'clip', clipId: clip.id };
}

export const INSTRUMENTS: Instrument[] = [
  // ── clip instruments ──
  {
    id: 'transcribe',
    label: 'Transcribe',
    icon: Captions,
    hue: 'var(--listen)',
    accepts: 'clip',
    effect: 'run',
    job: 'transcribe',
    async run(m, opts, ctx) {
      const { clipId, region } = clipOf(m);
      // one or the other (the model marks pauses only without speaker labels); labels are the default
      const pauses = opts.pauses === true;
      const speakerLabels = !pauses && opts.speakerLabels !== false;
      const note = await transcribeClip(
        clipId,
        { speakerLabels, pauses, region, record: record('transcribe', m, { speakerLabels, pauses }) },
        ctx.onText && ((_d, text) => ctx.onText?.(text)),
        ctx.signal,
      );
      return noteResult(clipId, note.id);
    },
  },
  {
    id: 'translate',
    label: 'Translate…',
    icon: Languages,
    hue: 'var(--listen)',
    accepts: 'clip',
    asks: 'language',
    effect: 'run',
    job: 'translate',
    async run(m, opts, ctx) {
      const { clipId, region } = clipOf(m);
      const language = String(opts.language ?? prefs.lastLanguage);
      const note = await translateClip(clipId, language, region, ctx.signal, record('translate', m, { language }));
      return noteResult(clipId, note.id);
    },
  },
  {
    id: 'describe',
    label: 'Describe',
    icon: ScanText,
    hue: 'var(--listen)',
    accepts: 'clip',
    effect: 'run',
    job: 'chat',
    async run(m, _opts, ctx) {
      const { clipId, region } = clipOf(m);
      const note = await describeClip(clipId, region, ctx.signal, record('describe', m, {}));
      return noteResult(clipId, note.id);
    },
  },
  {
    id: 'ask',
    label: 'Ask…',
    icon: MessageCircleQuestionMark,
    hue: 'var(--listen)',
    accepts: 'clip',
    asks: 'question',
    effect: 'run',
    job: 'chat',
    async run(m, opts, ctx) {
      const { clipId, region } = clipOf(m);
      const question = String(opts.question ?? '').trim();
      if (!question) throw new Error('Ask needs a question');
      const note = await askClip(clipId, question, ctx.onText && ((_d, text) => ctx.onText?.(text)), ctx.signal, {
        region,
        record: record('ask', m, { question }),
      });
      return noteResult(clipId, note.id);
    },
  },
  {
    id: 'speak-translation',
    label: 'Speak translation in this voice…',
    icon: Globe,
    hue: 'var(--speech)',
    accepts: 'clip',
    asks: 'language',
    effect: 'run',
    async run(m, opts, ctx) {
      const { clipId } = clipOf(m);
      const recipe = BUILTIN_RECIPES.find((r) => r.id === 'translate-voice')!;
      const language = String(opts.language ?? prefs.lastLanguage);
      const out = await runRecipe(recipe, clipId, { language }, ctx.signal, { onText: ctx.onText, onChunk: ctx.onChunk });
      return out[out.length - 1];
    },
  },
  {
    id: 'continue',
    label: 'Continue…',
    icon: StepForward,
    hue: 'var(--sound)',
    accepts: 'clip',
    asks: 'seconds',
    effect: 'run',
    job: 'continue',
    async run(m, opts, ctx) {
      const { clipId, region } = clipOf(m);
      const seconds = Number(opts.seconds ?? DEFAULT_CONTINUE_SECONDS);
      const clip = await continueClip(clipId, seconds, { region, variation: 'balanced', record: record('continue', m, { seconds }) }, ctx.signal, ctx.onChunk);
      return { kind: 'clip', clipId: clip.id };
    },
  },
  {
    id: 'sound-like',
    label: 'Sound like this',
    icon: Sparkles,
    hue: 'var(--sound)',
    accepts: 'clip',
    effect: 'open',
    async run(m) {
      const { clipId, region } = clipOf(m);
      await soundLike(clipId, region, record('describe', m, {}));
      return { kind: 'navigated' };
    },
  },
  {
    id: 'match-delivery',
    label: 'Match delivery',
    icon: Drama,
    hue: 'var(--speech)',
    accepts: 'clip',
    effect: 'open',
    async run(m) {
      const { clipId, region } = clipOf(m);
      const meta = await clipMeta(clipId);
      const instructions = await runJob('chat', `Match delivery · ${meta.name}`, (signal) =>
        matchDelivery(clipId, signal, { region, record: record('match-delivery', m, {}) }),
      );
      openSpeak({ instructions, instructionsFrom: meta.name });
      return { kind: 'navigated' };
    },
  },
  {
    id: 'use-as-voice',
    label: 'Use as voice',
    icon: UserRound,
    hue: 'var(--voice)',
    accepts: 'clip',
    effect: 'open',
    async run(m) {
      const { clipId, region } = clipOf(m);
      openSpeak({ voiceRefs: [{ kind: 'clip', clipId, start: region?.start, end: region?.end }] });
      return { kind: 'navigated' };
    },
  },
  {
    id: 'make-voice',
    label: 'Make voice…',
    icon: UserRoundPlus,
    hue: 'var(--voice)',
    accepts: 'clip',
    effect: 'open',
    async run(m) {
      const { clipId, region } = clipOf(m);
      openNewVoice({ clipId, region });
      return { kind: 'navigated' };
    },
  },
  {
    id: 'respeak',
    label: 'Re-speak',
    icon: Repeat,
    hue: 'var(--speech)',
    accepts: 'clip',
    effect: 'open',
    async run(m) {
      const { clipId, region } = clipOf(m);
      await respeak(clipId, region, record('transcribe', m, { speakerLabels: true }));
      return { kind: 'navigated' };
    },
  },
  // ── text instruments ──
  {
    id: 'speak',
    label: 'Speak',
    icon: Volume2,
    hue: 'var(--speech)',
    accepts: 'text',
    effect: 'run',
    job: 'speech',
    async run(m, opts, ctx) {
      const s = await speakSettings();
      return speakWith('speak', m, opts, s.voiceRefs, s.instructions, ctx);
    },
  },
  {
    id: 'speak-in',
    label: 'Speak in voice…',
    icon: Speech,
    hue: 'var(--speech)',
    accepts: 'text',
    asks: 'voice',
    effect: 'run',
    job: 'speech',
    async run(m, opts, ctx) {
      const voice = (opts.voice as VoiceRef | undefined) ?? { kind: 'default' };
      const s = await speakSettings();
      return speakWith('speak-in', m, { voice }, [voice], s.instructions, ctx);
    },
  },
  {
    id: 'speak-original',
    label: 'Speak in the original voice',
    icon: Undo2,
    hue: 'var(--speech)',
    accepts: 'text',
    effect: 'run',
    job: 'speech',
    async run(m, opts, ctx) {
      const clipId = m.kind === 'text' ? m.source?.clipId : undefined;
      if (!clipId) throw new Error('This text has no source recording');
      return speakWith('speak-original', m, opts, [{ kind: 'clip', clipId }], '', ctx);
    },
  },
  {
    id: 'open-in-speak',
    label: 'Open in Speak',
    icon: SquarePen,
    hue: 'var(--speech)',
    accepts: 'text',
    effect: 'open',
    async run(m) {
      openSpeak({ script: textOf(m) });
      return { kind: 'navigated' };
    },
  },
  {
    id: 'sound-prompt',
    label: 'Use as sound prompt',
    icon: AudioWaveform,
    hue: 'var(--sound)',
    accepts: 'text',
    effect: 'open',
    async run(m) {
      openSound({ tab: 'generate', prompt: textOf(m) });
      return { kind: 'navigated' };
    },
  },
  {
    id: 'write-on',
    label: 'Write on',
    icon: PenLine,
    hue: 'var(--textgen)',
    accepts: 'text',
    effect: 'open',
    async run(m) {
      openText({ text: textOf(m), continue: true });
      return { kind: 'navigated' };
    },
  },
  {
    id: 'to-dialogue',
    label: 'Send to Dialogue',
    icon: MessagesSquare,
    hue: 'var(--speech)',
    accepts: 'text',
    effect: 'open',
    async run(m) {
      await toDialogue(textOf(m), m.kind === 'text' ? m.source?.clipId : undefined);
      return { kind: 'navigated' };
    },
  },
  {
    id: 'copy',
    label: 'Copy',
    icon: Copy,
    hue: 'var(--text-2)',
    accepts: 'text',
    effect: 'run',
    async run(m) {
      const text = textOf(m);
      await navigator.clipboard.writeText(text);
      return { kind: 'text', text };
    },
  },
];

const BY_ID = new Map(INSTRUMENTS.map((i) => [i.id, i]));

export function instrument(id: InstrumentId): Instrument {
  const i = BY_ID.get(id);
  if (!i) throw new Error(`Unknown instrument ${id}`);
  return i;
}

/** The instruments for a material kind, in registry order; `speak-original` needs text with a source clip. */
export function instrumentsFor(kind: 'clip' | 'text', material?: Material): Instrument[] {
  return INSTRUMENTS.filter((i) => {
    if (i.accepts !== kind) return false;
    if (i.id === 'speak-original') return material?.kind === 'text' && !!material.source?.clipId;
    return true;
  });
}

/** A short name for material: the clip's name, or the start of the text. */
export function materialName(m: Material): string {
  if (m.kind === 'clip') return getClipMeta(m.clipId)?.name ?? 'Clip';
  const t = m.text.replace(/\s+/g, ' ').trim();
  return t.length > 32 ? `“${t.slice(0, 32).trimEnd()}…”` : `“${t}”`;
}

/** Runs an instrument without UI: as a job of its kind (when it has one), aborted by `ctx.signal` too. */
export function runInstrument(id: InstrumentId, material: Material, opts: Record<string, unknown> = {}, ctx: Partial<InstrumentCtx> = {}): Promise<InstrumentResult> {
  const inst = instrument(id);
  if (material.kind !== inst.accepts) return Promise.reject(new Error(`${inst.label} needs ${inst.accepts === 'clip' ? 'a clip' : 'text'}`));
  const outer = ctx.signal;
  const exec = (signal: AbortSignal) => inst.run(material, opts, { ...ctx, signal: outer ? AbortSignal.any([outer, signal]) : signal });
  if (!inst.job) return exec(outer ?? new AbortController().signal);
  return runJob(inst.job, `${inst.label.replace(/…$/, '')} · ${materialName(material)}`, exec);
}

/** The ask prefill for an instrument: the stored option, else the last language / no question / Speak's voice / 8 s. */
export async function askPrefill(inst: Instrument, opts: Record<string, unknown> = {}): Promise<AskAnswer> {
  switch (inst.asks) {
    case 'language':
      return { language: typeof opts.language === 'string' ? opts.language : prefs.lastLanguage };
    case 'question':
      return { question: typeof opts.question === 'string' ? opts.question : '' };
    case 'voice':
      return { voice: (opts.voice as VoiceRef | undefined) ?? (await speakSettings()).voiceRefs[0] };
    case 'seconds':
      return { seconds: typeof opts.seconds === 'number' ? opts.seconds : DEFAULT_CONTINUE_SECONDS };
    default:
      return {};
  }
}

async function execute(inst: Instrument, material: Material, opts: Record<string, unknown>, anchor: HTMLElement | null | undefined): Promise<void> {
  const retry = () => void execute(inst, material, opts, anchor);
  if (inst.id === 'copy') {
    try {
      await inst.run(material, opts, { signal: new AbortController().signal });
      toast('Copied', { kind: 'ok' });
    } catch (err) {
      reportError(err);
    }
    return;
  }
  if (inst.effect === 'open') {
    try {
      await runInstrument(inst.id, material, opts);
    } catch (err) {
      reportError(err, retry);
    }
    return;
  }
  await runInCard(inst.label.replace(/…$/, ''), materialName(material), anchor, (ctx) => runInstrument(inst.id, material, opts, ctx), retry);
}

/**
 * The UI entry point: asks the instrument's option (InstrumentPopover at `anchor`), then runs it in a ResultCard
 * ('run') or performs it and navigates ('open'). Copy writes the clipboard and toasts.
 */
export async function invoke(id: InstrumentId, material: Material, anchor?: HTMLElement | null): Promise<void> {
  const inst = instrument(id);
  let opts: Record<string, unknown> = {};
  if (inst.asks) {
    const answer = await ask(inst.asks, inst.label, anchor, await askPrefill(inst));
    if (!answer) return;
    opts = { ...answer };
  }
  await execute(inst, material, opts, anchor);
}

/** Opens a result: a clip's detail page, or the Listen tab of a note's kind. */
export function openResult(r: InstrumentResult) {
  if (r.kind === 'clip') go(`/clip/${r.clipId}`);
  if (r.kind !== 'note') return;
  const kind = getClipMeta(r.clipId)?.notes.find((n) => n.id === r.noteId)?.kind;
  openListen(r.clipId, kind ? NOTE_TAB[kind] : 'transcribe');
}
