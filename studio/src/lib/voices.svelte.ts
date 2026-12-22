/**
 * Voices on the server merged with the bundled starter roster: a registered voice whose name is in the roster is a
 * starter voice (display name, language, blurb, tags); others carry local meta from kv `voice:<name>`.
 */
import type { VoiceRef } from './api/voice-ref';
import { createVoice, deleteVoice, listVoices, type ServerVoice } from './api/voices';
import rosterJson from '../data/starter-voices.json';
import { kvDelete, kvGet, kvSet } from './store/db';

export interface Language {
  name: string;
  native: string;
}

export type StarterTag = 'roomy' | 'read';

export interface RosterVoice {
  name: string;
  display: string;
  lang: string;
  gender: 'female' | 'male';
  age: number;
  blurb: string;
  tags: StarterTag[];
  pick: string;
  pickId: string;
}

export interface VoiceEntry {
  name: string;
  display: string;
  starter: boolean;
  lang?: string;
  gender?: 'female' | 'male';
  age?: number;
  blurb?: string;
  tags: StarterTag[];
  refText: string;
  durationS: number;
  /** Speaker palette index 0–5. */
  hue: number;
  /** Unix ms. */
  created: number;
  description?: string;
  sourceClipId?: string;
}

/** Local metadata of a voice of your own, in kv `voice:<name>`. */
export interface VoiceMeta {
  hue: number;
  description?: string;
  sourceClipId?: string;
}

export const LANGUAGES: Record<string, Language> = rosterJson.languages;
export const ROSTER: RosterVoice[] = rosterJson.voices as RosterVoice[];

const rosterIndex = new Map(ROSTER.map((v, i) => [v.name, i]));
const HUE_NEXT = 'voice-hue-next';

export const voices = $state<{ list: VoiceEntry[]; loaded: boolean }>({ list: [], loaded: false });

function hashHue(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 6;
}

/** Server voices merged with the roster and local meta: your voices newest first, then starters in roster order. */
export function mergeVoices(server: ServerVoice[], metas: Record<string, VoiceMeta | undefined>): VoiceEntry[] {
  const own: VoiceEntry[] = [];
  const starters: VoiceEntry[] = [];
  for (const v of server) {
    const base = { name: v.name, refText: v.ref_text ?? '', durationS: v.duration_s, created: v.created_at * 1000 };
    const i = rosterIndex.get(v.name);
    if (i !== undefined) {
      const r = ROSTER[i];
      starters.push({ ...base, display: r.display, starter: true, lang: r.lang, gender: r.gender, age: r.age, blurb: r.blurb, tags: r.tags, hue: i % 6 });
    } else {
      const m = metas[v.name];
      own.push({ ...base, display: v.name, starter: false, tags: [], hue: m?.hue ?? hashHue(v.name), description: m?.description, sourceClipId: m?.sourceClipId });
    }
  }
  own.sort((a, b) => b.created - a.created);
  starters.sort((a, b) => (rosterIndex.get(a.name) ?? 0) - (rosterIndex.get(b.name) ?? 0));
  return [...own, ...starters];
}

export async function refreshVoices(signal?: AbortSignal): Promise<void> {
  const { uploaded } = await listVoices(signal);
  const metas: Record<string, VoiceMeta | undefined> = {};
  await Promise.all(
    uploaded
      .filter((v) => !rosterIndex.has(v.name))
      .map(async (v) => {
        metas[v.name] = await kvGet<VoiceMeta>(`voice:${v.name}`);
      }),
  );
  voices.list = mergeVoices(uploaded, metas);
  voices.loaded = true;
}

/** Stores local meta for a new voice of your own; its color is the next in round-robin order. */
export async function saveVoiceMeta(name: string, meta: { description?: string; sourceClipId?: string }): Promise<VoiceMeta> {
  const hue = (await kvGet<number>(HUE_NEXT)) ?? 0;
  await kvSet(HUE_NEXT, (hue + 1) % 6);
  const full: VoiceMeta = { hue, ...meta };
  await kvSet(`voice:${name}`, full);
  return full;
}

/** Registers a voice on the server, records its local meta and refreshes the list. */
export async function addVoice(
  name: string,
  sample: Blob,
  refText: string,
  meta: { description?: string; sourceClipId?: string } = {},
  signal?: AbortSignal,
): Promise<void> {
  await createVoice(name, sample, refText, signal);
  await saveVoiceMeta(name, meta);
  await refreshVoices();
}

/** Deletes a voice on the server (for everyone), drops its local meta and refreshes the list. */
export async function removeVoice(name: string): Promise<void> {
  await deleteVoice(name);
  await kvDelete(`voice:${name}`);
  await refreshVoices();
}

export function findVoice(name: string): VoiceEntry | undefined {
  return voices.list.find((v) => v.name === name);
}

/** The named starter voice when the server has it, else Default. */
export function defaultVoice(name: 'harper' | 'callum'): VoiceRef {
  return findVoice(name) ? { kind: 'registered', name } : { kind: 'default' };
}

const PREVIEW_FALLBACK = 'Hello! This is how I sound when I read a sentence aloud.';

/** The first sentence of `text` (ends at . ! ? followed by a space or the end, or at 。！？।), at most 160 chars. */
export function firstSentence(text: string): string {
  const t = text.trim();
  const m = /^.*?(?:[.!?](?=\s|$)|[。！？।])/su.exec(t);
  return (m ? m[0] : t).slice(0, 160).trim();
}

/** What Preview speaks for a voice: the first sentence of its reference transcript, else a stock sentence. */
export function previewText(entry: VoiceEntry): string {
  return firstSentence(entry.refText) || PREVIEW_FALLBACK;
}

/** "English · English" for a roster language code (the code itself when unknown). */
export function languageLabel(code: string): string {
  const l = LANGUAGES[code];
  return l ? `${l.name} · ${l.native}` : code;
}

/** "F · 30s" for a starter voice; '' when gender or age is unknown. */
export function ageLabel(entry: Pick<VoiceEntry, 'gender' | 'age'>): string {
  if (!entry.gender || entry.age === undefined) return '';
  return `${entry.gender === 'female' ? 'F' : 'M'} · ${Math.floor(entry.age / 10) * 10}s`;
}
