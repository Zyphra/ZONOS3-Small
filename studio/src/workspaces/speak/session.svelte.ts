/**
 * Speak's live session: the one current `speak` doc (kept for the page's lifetime, so takes still land in it after
 * leaving Speak) and the actions that render generations: Generate, Again with this seed, director's notes and the
 * delivery grid, each followed by Heard as and Best of N.
 */
import { voiceFields, type VoiceFields } from '../../lib/api/voice-ref';
import { playClip, streamStart, type LiveHandle } from '../../lib/audio/transport.svelte';
import { heardAs, type HeardResult } from '../../lib/checks';
import { reportError } from '../../lib/errors';
import { dimension } from '../../lib/grid';
import { runJob } from '../../lib/jobs.svelte';
import {
  bestTake,
  keptToast,
  newSpeakDoc,
  nextSeed,
  NOTE_TAKES,
  paramsOf,
  planGrid,
  planNote,
  planTakes,
  pruneUnfinished,
  randomSeed,
  renderTake,
  type Generation,
  type SpeakDoc,
  type TakeSlot,
} from '../../lib/speak';
import { useDoc, type DocHandle } from '../../lib/store/docs.svelte';
import { prefs } from '../../lib/store/prefs.svelte';
import { toast } from '../../lib/toasts.svelte';
import { defaultVoice } from '../../lib/voices.svelte';

/** Transient per-page state: audio received per rendering slot, takes being checked, the auditioned take. */
export const live = $state<{
  progress: Record<string, number>;
  checking: Record<string, boolean>;
  auditioned: string | null;
  /** Per generation: the take card showing its actions (clip id), when the user chose one. */
  open: Record<string, string | null>;
}>({ progress: {}, checking: {}, auditioned: null, open: {} });

let handle: DocHandle<SpeakDoc> | null = null;
let pruned = false;

/** Whether the Speak doc has been opened on this page. */
export const handleCreated = (): boolean => handle !== null;

/** The current Speak doc (created on first use with Harper as the voice when installed; never destroyed). */
export function speakHandle(): DocHandle<SpeakDoc> {
  handle ??= useDoc<SpeakDoc>('speak', null, () => ({ title: 'Speak', data: newSpeakDoc([defaultVoice('harper')]) }));
  return handle;
}

/** Once the doc has loaded: drops takes an earlier page left unfinished (it was closed mid-render). */
export function pruneOnce(): void {
  const d = handle?.doc?.data;
  if (pruned || !d) return;
  pruned = true;
  d.generations = pruneUnfinished(d.generations);
}

const data = (): SpeakDoc | null => handle?.doc?.data ?? null;
const findGen = (id: string): Generation | undefined => data()?.generations.find((g) => g.id === id);

function removeSlot(genId: string, slotId: string) {
  const d = data();
  const g = findGen(genId);
  if (!d || !g) return;
  g.takes = g.takes.filter((t) => t.id !== slotId);
  if (!g.takes.length) d.generations = d.generations.filter((x) => x.id !== genId);
}

const jobTitle = (script: string): string => {
  const t = script.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > 30 ? `${t.slice(0, 30)}…` : t;
};

async function renderSlot(gen: Generation, slot: TakeSlot, fields: VoiceFields, stream: boolean, check: boolean, retry: () => void): Promise<HeardResult | null> {
  const label = gen.kind === 'grid' ? `Grid ${slot.label}` : `Take ${slot.label}${slot.wildcard ? ' · Wildcard' : ''}`;
  let player = null as LiveHandle | null;
  let received = 0;
  try {
    const clip = await runJob('speech', `${label} · ${jobTitle(gen.params.script)}`, (signal) => {
      if (stream) player = streamStart(label);
      return renderTake(
        gen.params,
        slot,
        fields,
        (pcm) => {
          player?.push(pcm);
          received += pcm.length;
          live.progress[slot.id] = received / 44100;
        },
        signal,
      );
    });
    player?.end();
    player?.setClipId(clip.id);
    delete live.progress[slot.id];
    const s = findGen(gen.id)?.takes.find((t) => t.id === slot.id);
    if (s) s.clipId = clip.id;
    if (!check) return null;
    live.checking[clip.id] = true;
    try {
      return await heardAs(clip.id, gen.params.script);
    } catch (e) {
      reportError(e);
      return null;
    } finally {
      delete live.checking[clip.id];
    }
  } catch (e) {
    player?.stop();
    delete live.progress[slot.id];
    removeSlot(gen.id, slot.id);
    reportError(e, retry);
    return null;
  }
}

/** Adds `gen` to the doc (newest first) and renders its takes in parallel, then the checks and Best of N. */
async function run(gen: Generation, retry: () => void): Promise<void> {
  const d = data();
  if (!d) return;
  d.generations.unshift(gen);
  const bestOfN = d.bestOfN && gen.kind === 'takes' && gen.takes.length > 1;
  const check = prefs.checkTakes || bestOfN;
  let fields: VoiceFields;
  try {
    fields = await voiceFields(gen.params.voiceRefs);
  } catch (e) {
    const dd = data();
    if (dd) dd.generations = dd.generations.filter((g) => g.id !== gen.id);
    reportError(e, retry);
    return;
  }
  const stream = prefs.autoplay && gen.kind === 'takes';
  const heard = await Promise.all(gen.takes.map((slot, i) => renderSlot(gen, slot, fields, stream && i === 0, check, retry)));
  if (!bestOfN) return;
  const i = bestTake(heard.map((h) => h?.align.rate));
  const g = findGen(gen.id);
  const slot = g?.takes.find((t) => t.id === gen.takes[i]?.id);
  const h = heard[i];
  if (!g || !slot?.clipId || !h) return;
  g.keeperId = slot.clipId;
  g.keptByBest = true;
  toast(keptToast(slot.label, h.align.rate, h.align.unit), { kind: 'ok' });
  if (prefs.autoplay) audition(slot.clipId);
}

/** Generate: N takes of the current script (locked seed, else a new seed per take). */
export function generate(): void {
  const d = data();
  if (!d || !d.script.trim()) return;
  const seeds = Array.from({ length: Math.min(4, Math.max(1, d.variations)) }, () => nextSeed(d));
  void run(planTakes(paramsOf(d), seeds), generate);
}

/** Again with this seed: one take of the current script and settings on `seed`. */
export function again(seed: number): void {
  const d = data();
  if (!d || !d.script.trim()) return;
  void run(planTakes(paramsOf(d), [seed]), () => again(seed));
}

/** A director's note on a take: 3 new takes nested under it (A, B, C Wildcard). */
export function direct(genId: string, slotId: string, note: string): void {
  const parent = findGen(genId);
  const take = parent?.takes.find((t) => t.id === slotId);
  if (!parent || !take) return;
  const child = planNote($state.snapshot(parent) as Generation, $state.snapshot(take) as TakeSlot, note, Array.from({ length: NOTE_TAKES }, randomSeed));
  if (!child) {
    toast('Instructions are too long to add a note', { kind: 'bad' });
    return;
  }
  void run(child, () => direct(genId, slotId, note));
}

/** Render grid: 3 or 9 cells on one seed. */
export function renderGrid(): void {
  const d = data();
  if (!d || !d.script.trim()) return;
  const b = d.grid.b && d.grid.b !== d.grid.a ? dimension(d.grid.b) : undefined;
  void run(planGrid(paramsOf(d), dimension(d.grid.a), b, nextSeed(d)), renderGrid);
}

/** Plays a take and makes it the auditioned one (S stars it). */
export function audition(clipId: string): void {
  live.auditioned = clipId;
  playClip(clipId).catch((e) => reportError(e));
}

/** Stars (or unstars) a take as its generation's keeper. */
export function star(genId: string, clipId: string): void {
  const g = findGen(genId);
  if (!g) return;
  g.keeperId = g.keeperId === clipId ? null : clipId;
  g.keptByBest = false;
}

/** Stars the auditioned take. */
export function starAuditioned(): void {
  const id = live.auditioned;
  const g = id ? data()?.generations.find((x) => x.takes.some((t) => t.clipId === id)) : undefined;
  if (g && id) star(g.id, id);
}

/** Grid Adopt: the cell's instructions become the doc's, and its take is starred. */
export function adopt(genId: string, slot: TakeSlot): void {
  const d = data();
  const g = findGen(genId);
  if (!d || !g || !slot.clipId) return;
  d.instructions = slot.instructions;
  d.instructionsFrom = null;
  g.keeperId = slot.clipId;
  g.keptByBest = false;
}
