/** Pure rules of the Voices workspace: starter filters, voice-name validation and the reference-length hints. */
import { LANGUAGES, type VoiceEntry } from '../../lib/voices.svelte';
import type { Region } from '../../lib/store/types';

export type Gender = 'all' | 'female' | 'male';

export interface StarterFilter {
  /** A roster language code, or '' for all languages. */
  lang: string;
  gender: Gender;
  query: string;
}

function norm(s: string): string {
  return s.normalize('NFKC').toLocaleLowerCase();
}

/** Roster languages that have at least one installed starter voice, ordered by English name. */
export function starterLanguages(list: VoiceEntry[]): string[] {
  const codes = new Set<string>();
  for (const v of list) if (v.starter && v.lang) codes.add(v.lang);
  const name = (c: string) => LANGUAGES[c]?.name ?? c;
  return [...codes].sort((a, b) => name(a).localeCompare(name(b), 'en'));
}

/** Installed starter voices that pass the language, gender and search filters (search: name, blurb, language). */
export function filterStarters(list: VoiceEntry[], f: StarterFilter): VoiceEntry[] {
  const q = norm(f.query.trim());
  return list.filter((v) => {
    if (!v.starter) return false;
    if (f.lang && v.lang !== f.lang) return false;
    if (f.gender !== 'all' && v.gender !== f.gender) return false;
    if (!q) return true;
    const lang = v.lang ? LANGUAGES[v.lang] : undefined;
    return [v.display, v.name, v.blurb, lang?.name, lang?.native].some((s) => !!s && norm(s).includes(q));
  });
}

export const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Why a voice name can't be used ('' when it can). `taken` lists the names already on the server. */
export function nameProblem(name: string, taken: readonly string[] = []): string {
  if (!name) return 'Give the voice a name';
  if (!NAME_RE.test(name)) return 'Letters, numbers, _ and - only, up to 64 characters';
  if (name.toLowerCase() === 'default') return '“default” is reserved';
  if (taken.includes(name)) return 'That name is taken';
  return '';
}

export const MIN_SECONDS = 1;
export const SHORT_SECONDS = 3;
export const MAX_SECONDS = 240;
export const DEFAULT_REGION_SECONDS = 20;

export interface DurationHint {
  level: 'bad' | 'warn' | 'info';
  text: string;
}

/** The reference-length hint: under 1 s blocks, under 3 s warns, over 240 s notes the cut. */
export function durationHint(seconds: number): DurationHint | null {
  if (seconds < MIN_SECONDS) return { level: 'bad', text: 'At least 1 s' };
  if (seconds < SHORT_SECONDS) return { level: 'warn', text: 'Short references clone poorly' };
  if (seconds > MAX_SECONDS) return { level: 'info', text: 'Only the first 240 s are used' };
  return null;
}

/** The region a new voice starts with: the first 20 s of the clip (all of it when shorter). */
export function defaultRegion(duration: number): Region {
  return { start: 0, end: Math.min(duration, DEFAULT_REGION_SECONDS) };
}

/** The part of the region that is sent: at most its first 240 s. */
export function sentRegion(r: Region): Region {
  return { start: r.start, end: Math.min(r.end, r.start + MAX_SECONDS) };
}

/** "0:20" for a time in seconds. */
export function clock(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

/** Starter tag chips and their tooltips. */
export const TAG_TEXT = {
  roomy: { label: 'Roomy', tip: 'Recorded in a lively room: takes carry some room sound' },
  read: { label: 'Read style', tip: 'Learned from read or prepared speech: less conversational' },
} as const;

/** "made today", "made yesterday", else "made <date>" for a creation time (Unix ms). */
export function madeLabel(created: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(created)) / 86_400_000);
  if (days <= 0) return 'made today';
  if (days === 1) return 'made yesterday';
  return `made ${new Date(created).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
}
