/**
 * Recipes: reusable instrument chains. Built-ins plus saved ones (kv `recipe:<uuid>`). A saved recipe is read back
 * from a clip's chain of `instrument` provenance records (`chainOf`). An option `{"$ref":"root"}` means the clip the
 * run started from.
 */
import { ASK_KEY, askPrefill, instrument, materialName, runInstrument, type InstrumentId, type InstrumentResult } from './instruments';
import type { Material } from './material.svelte';
import { voiceLabel } from './api/voice-ref';
import { ask, resultMaterial, runInCard, type AskAnswer } from './results.svelte';
import { clipMeta } from './flows/open';
import { ACTIONS_QUESTION, SUMMARY_QUESTION } from './flows/notes';
import { getClipMeta, newId, updateClip } from './store/clips.svelte';
import { kvList, kvSet } from './store/db';
import type { InstrumentRecord, RecipeRecord } from './store/types';

export interface RecipeStep {
  instrument: InstrumentId;
  input: 'previous' | 'root';
  options: Record<string, unknown>;
}

export interface Recipe {
  id: string;
  label: string;
  builtin: boolean;
  steps: RecipeStep[];
}

const ROOT_REF = { $ref: 'root' } as const;

export const BUILTIN_RECIPES: Recipe[] = [
  {
    id: 'translate-voice',
    label: 'Translate in the original voice',
    builtin: true,
    steps: [
      { instrument: 'translate', input: 'root', options: { language: 'French' } },
      { instrument: 'speak-in', input: 'previous', options: { voice: { kind: 'clip', clipId: ROOT_REF } } },
    ],
  },
  {
    id: 'meeting-notes',
    label: 'Meeting notes',
    builtin: true,
    steps: [
      { instrument: 'transcribe', input: 'root', options: { speakerLabels: true } },
      { instrument: 'ask', input: 'root', options: { question: SUMMARY_QUESTION } },
      { instrument: 'ask', input: 'root', options: { question: ACTIONS_QUESTION } },
    ],
  },
];

const KV_PREFIX = 'recipe:';

/** Built-ins, then saved recipes (oldest first). */
export async function listRecipes(): Promise<Recipe[]> {
  const saved = (await kvList(KV_PREFIX)).map((r) => r.value as Recipe);
  return [...BUILTIN_RECIPES, ...saved];
}

/** The recipes the clip menu and palette offer: those whose first step accepts a clip. */
export async function clipRecipes(): Promise<Recipe[]> {
  return (await listRecipes()).filter((r) => r.steps[0] && instrument(r.steps[0].instrument).accepts === 'clip');
}

const isRootRef = (v: unknown): boolean => !!v && typeof v === 'object' && '$ref' in v && v.$ref === 'root';

/** Deep copy of `v` with `{$ref:'root'}` replaced by `rootClipId`. */
function resolveRefs(v: unknown, rootClipId: string): unknown {
  if (isRootRef(v)) return rootClipId;
  if (Array.isArray(v)) return v.map((x) => resolveRefs(x, rootClipId));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveRefs(x, rootClipId)]));
  return v;
}

/** Deep copy of `v` with every string equal to `rootClipId` replaced by `{$ref:'root'}`. */
function refRoot(v: unknown, rootClipId: string): unknown {
  if (v === rootClipId) return { ...ROOT_REF };
  if (Array.isArray(v)) return v.map((x) => refRoot(x, rootClipId));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, refRoot(x, rootClipId)]));
  return v;
}

/** The option key a step asks for, if its instrument asks. */
function askedKey(step: RecipeStep): string | undefined {
  const asks = instrument(step.instrument).asks;
  return asks && ASK_KEY[asks];
}

export interface RecipeRunOptions {
  /**
   * Asks a step's option again (prefilled with its stored value); resolves to the answer, or null to cancel the run.
   * Without it, stored values are used.
   */
  ask?: (step: RecipeStep, index: number, prefill: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  /** Streaming hooks for the final step. */
  onText?: (text: string) => void;
  onChunk?: (pcm: Float32Array) => void;
}

/**
 * Runs a recipe's steps in order through the instruments, starting from `rootClipId`. An asked option comes from
 * `overrides` (by option key), else from `opts.ask`, else the stored value. The final clip (or, for a recipe that
 * only makes notes, each note) gets `provenance.recipe`. Resolves to each step's result.
 */
export async function runRecipe(
  recipe: Recipe,
  rootClipId: string,
  overrides: Record<string, unknown> = {},
  signal?: AbortSignal,
  opts: RecipeRunOptions = {},
): Promise<InstrumentResult[]> {
  const root: Material = { kind: 'clip', clipId: rootClipId };
  let prev: Material = root;
  const results: InstrumentResult[] = [];
  const asked: Record<string, unknown> = {};
  const run: RecipeRecord['run'] = [];
  for (const [i, step] of recipe.steps.entries()) {
    const options = resolveRefs(step.options, rootClipId) as Record<string, unknown>;
    const key = askedKey(step);
    if (key && key in overrides) options[key] = overrides[key];
    else if (key && opts.ask) {
      const answer = await opts.ask(step, i, { ...options });
      if (!answer) throw new DOMException('The recipe was cancelled.', 'AbortError');
      Object.assign(options, answer);
    }
    if (key) asked[key] = options[key];
    const last = i === recipe.steps.length - 1;
    const input = step.input === 'root' ? root : prev;
    const res = await runInstrument(step.instrument, input, options, { signal, onText: last ? opts.onText : undefined, onChunk: last ? opts.onChunk : undefined });
    results.push(res);
    if (res.kind === 'clip') run.push({ instrument: step.instrument, output: { clipId: res.clipId } });
    else if (res.kind === 'note') run.push({ instrument: step.instrument, output: { noteId: res.noteId } });
    const next = resultMaterial(res);
    if (!next) break;
    prev = next;
  }
  const rec: RecipeRecord = { id: recipe.id, options: asked, run };
  const final = results[results.length - 1];
  if (final?.kind === 'clip') {
    const meta = await clipMeta(final.clipId);
    await updateClip(final.clipId, { provenance: { ...meta.provenance, recipe: rec } });
  } else {
    const noteIds = new Set(run.flatMap((r) => ('noteId' in r.output ? [r.output.noteId] : [])));
    const byClip = new Set(results.flatMap((r) => (r.kind === 'note' ? [r.clipId] : [])));
    for (const clipId of byClip) {
      const meta = await clipMeta(clipId);
      const notes = meta.notes.map((n) => (noteIds.has(n.id) ? { ...n, params: { ...n.params, recipe: rec } } : n));
      await updateClip(clipId, { notes });
    }
  }
  return results;
}

/** One step of a clip's chain and the clip or note it produced. */
export interface ChainLink {
  step: RecipeStep;
  record: InstrumentRecord;
  output: { clipId: string; noteId?: string };
}

export interface Chain {
  /** Where the chain starts: material without instrument provenance. */
  root: Material;
  steps: RecipeStep[];
  links: ChainLink[];
}

const MAX_CHAIN = 32;

/**
 * Follows a clip's `instrument` records back (clip → note → clip …) to material without one, the root. Steps run
 * root-first; the first takes input `root`, the rest `previous`. Options are as recorded (root id not replaced).
 */
export async function chainOf(clipId: string): Promise<Chain> {
  const links: ChainLink[] = [];
  let meta = await clipMeta(clipId);
  let output: { clipId: string; noteId?: string } = { clipId };
  let rec = meta.provenance.instrument;
  let root: Material = { kind: 'clip', clipId };
  while (rec && links.length < MAX_CHAIN) {
    links.unshift({ step: { instrument: rec.instrument as InstrumentId, input: 'previous', options: rec.options }, record: rec, output });
    const input = rec.input;
    if ('text' in input) {
      root = { kind: 'text', text: input.text };
      break;
    }
    meta = await clipMeta(input.clipId);
    if ('noteId' in input) {
      const note = meta.notes.find((n) => n.id === input.noteId);
      if (!note) throw new Error('A note this clip was made from no longer exists');
      output = { clipId: input.clipId, noteId: input.noteId };
      root = { kind: 'text', text: note.text, source: { clipId: input.clipId, noteId: input.noteId } };
      rec = note.params.instrument as InstrumentRecord | undefined;
    } else {
      output = { clipId: input.clipId };
      root = { kind: 'clip', clipId: input.clipId };
      rec = meta.provenance.instrument;
    }
  }
  if (links[0]) links[0].step.input = 'root';
  return { root, steps: links.map((l) => l.step), links };
}

/** A recipe from a chain: options naming the root clip become `{$ref:'root'}`. */
export function recipeFromChain(chain: Chain, label: string, id: string = newId()): Recipe {
  const rootId = chain.root.kind === 'clip' ? chain.root.clipId : null;
  const steps = chain.steps.map((s) => ({ ...s, options: (rootId ? refRoot(s.options, rootId) : s.options) as Record<string, unknown> }));
  return { id, label, builtin: false, steps };
}

/** Saves the chain that made `clipId` (≥ 2 steps) as a recipe named `name`, in kv `recipe:<uuid>`. */
export async function saveRecipe(name: string, clipId: string): Promise<Recipe> {
  const chain = await chainOf(clipId);
  if (chain.steps.length < 2) throw new Error('Only a chain of two or more steps can be saved as a recipe');
  const recipe = recipeFromChain(chain, name.trim() || 'Untitled recipe');
  await kvSet(`${KV_PREFIX}${recipe.id}`, recipe);
  return recipe;
}

/** "Translate · French", "Speak in voice · clip", "Continue · 8 s": a step's label and its option summary. */
export function stepLabel(step: RecipeStep, rootClipId?: string): string {
  const inst = instrument(step.instrument);
  const label = inst.label.replace(/…$/, '');
  const o = step.options;
  let summary = '';
  if (inst.asks === 'language' && typeof o.language === 'string') summary = o.language;
  if (inst.asks === 'question' && typeof o.question === 'string') summary = o.question.length > 24 ? `${o.question.slice(0, 24).trimEnd()}…` : o.question;
  if (inst.asks === 'seconds' && typeof o.seconds === 'number') summary = `${o.seconds} s`;
  if (inst.asks === 'voice' && o.voice && typeof o.voice === 'object') {
    const v = o.voice;
    if ('name' in v && typeof v.name === 'string') summary = voiceLabel({ kind: 'registered', name: v.name });
    else if ('clipId' in v) summary = isRootRef(v.clipId) || v.clipId === rootClipId ? 'clip' : (getClipMeta(String(v.clipId))?.name ?? 'clip');
    else summary = 'Default';
  }
  return summary ? `${label} · ${summary}` : label;
}

/**
 * The UI entry for running a recipe on a clip: asks each asking step's option (prefilled with its stored value)
 * at `anchor`, then runs it in a ResultCard showing the final result. `ask: false` runs it with the stored options.
 */
export async function invokeRecipe(recipe: Recipe, clipId: string, anchor: HTMLElement | null, opts: { ask?: boolean } = {}): Promise<void> {
  const answers: Record<string, unknown>[] = [];
  for (const step of recipe.steps) {
    const inst = instrument(step.instrument);
    if (!inst.asks || opts.ask === false) {
      answers.push({});
      continue;
    }
    const stored = resolveRefs(step.options, clipId) as Record<string, unknown>;
    const answer: AskAnswer | null = await ask(inst.asks, `${recipe.label}: ${inst.label}`, anchor, await askPrefill(inst, stored));
    if (!answer) return;
    answers.push({ ...answer });
  }
  const subject = materialName({ kind: 'clip', clipId });
  const start = async (): Promise<void> => {
    await runInCard(
      recipe.label,
      subject,
      anchor,
      async (ctx) => {
        const out = await runRecipe(recipe, clipId, {}, ctx.signal, { ask: async (_s, i) => answers[i], onText: ctx.onText, onChunk: ctx.onChunk });
        return out[out.length - 1] ?? { kind: 'navigated' };
      },
      () => void start(),
    );
  };
  await start();
}
