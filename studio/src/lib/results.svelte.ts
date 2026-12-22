/**
 * UI state of instrument runs, rendered by `ResultCards.svelte` (mounted once by App): the open asks popover and the
 * open ResultCards. `runInCard` runs anything that yields an InstrumentResult inside a card, streaming text into it
 * and audio to the transport (when Autoplay is on).
 */
import { isAbort } from './api/client';
import type { VoiceRef } from './api/voice-ref';
import { streamStart, type LiveHandle } from './audio/transport.svelte';
import { reportError } from './errors';
import type { InstrumentResult } from './instruments';
import type { Material } from './material.svelte';
import { getClipMeta } from './store/clips.svelte';
import { prefs } from './store/prefs.svelte';

export type AskKind = 'language' | 'question' | 'voice' | 'seconds';

/** What an ask fills in: `{language}`, `{question}`, `{voice}` or `{seconds}`. */
export interface AskAnswer {
  language?: string;
  question?: string;
  voice?: VoiceRef;
  seconds?: number;
}

export interface AskRequest {
  id: number;
  asks: AskKind;
  /** The instrument label ("Translate…"), shown as the popover title. */
  title: string;
  anchor: HTMLElement | null;
  prefill: AskAnswer;
  resolve: (answer: AskAnswer | null) => void;
}

export interface ResultCardState {
  id: number;
  /** "Transcribe", "Translate in the original voice". */
  label: string;
  /** The material's name ("Team sync", "Selection"). */
  subject: string;
  anchor: HTMLElement | null;
  state: 'running' | 'done';
  /** Streamed or final text. */
  text: string;
  result: InstrumentResult | null;
  controller: AbortController;
}

export const MAX_CARDS = 3;

export const results = $state<{ cards: ResultCardState[]; asking: AskRequest | null }>({ cards: [], asking: null });

let nextId = 1;

/** Opens the asks popover (one at a time) and resolves to the answer, or null when dismissed. */
export function ask(asks: AskKind, title: string, anchor: HTMLElement | null | undefined, prefill: AskAnswer = {}): Promise<AskAnswer | null> {
  results.asking?.resolve(null);
  const { promise, resolve } = Promise.withResolvers<AskAnswer | null>();
  const id = nextId++;
  results.asking = {
    id,
    asks,
    title,
    anchor: anchor ?? null,
    prefill,
    resolve: (answer) => {
      if (results.asking?.id === id) results.asking = null;
      if (answer?.language) prefs.lastLanguage = answer.language;
      resolve(answer);
    },
  };
  return promise;
}

export function closeCard(id: number) {
  const i = results.cards.findIndex((c) => c.id === id);
  if (i >= 0) results.cards.splice(i, 1);
}

/** Stops a running card's request (the card closes). */
export function stopCard(id: number) {
  results.cards.find((c) => c.id === id)?.controller.abort();
}

/** The material a result is: its clip, its note's text (with its source), or plain text. */
export function resultMaterial(r: InstrumentResult): Material | null {
  if (r.kind === 'clip') return { kind: 'clip', clipId: r.clipId };
  if (r.kind === 'text') return { kind: 'text', text: r.text };
  if (r.kind === 'note') {
    const note = getClipMeta(r.clipId)?.notes.find((n) => n.id === r.noteId);
    return { kind: 'text', text: note?.text ?? '', source: { clipId: r.clipId, noteId: r.noteId } };
  }
  return null;
}

export interface CardRunCtx {
  signal: AbortSignal;
  onText: (text: string) => void;
  onChunk: (pcm: Float32Array) => void;
}

/**
 * Shows a running ResultCard and runs `fn` in it. Text streams into the card; audio streams to the transport when
 * Autoplay is on. Errors go to `reportError` (with `retry`) and close the card, as does Stop.
 */
export async function runInCard(
  label: string,
  subject: string,
  anchor: HTMLElement | null | undefined,
  fn: (ctx: CardRunCtx) => Promise<InstrumentResult>,
  retry?: () => void,
): Promise<InstrumentResult | null> {
  const id = nextId++;
  const controller = new AbortController();
  results.cards.push({ id, label, subject, anchor: anchor ?? null, state: 'running', text: '', result: null, controller });
  while (results.cards.length > MAX_CARDS) results.cards.shift();
  const card = () => results.cards.find((c) => c.id === id);
  /** The transport stream, started by the first audio chunk. */
  const out: { live: LiveHandle | null } = { live: null };
  try {
    const result = await fn({
      signal: controller.signal,
      onText: (text) => {
        const c = card();
        if (c) c.text = text;
      },
      onChunk: (pcm) => {
        if (!prefs.autoplay || controller.signal.aborted) return;
        out.live ??= streamStart(`${label} · ${subject}`);
        out.live.push(pcm);
      },
    });
    if (result.kind === 'clip') out.live?.setClipId(result.clipId);
    out.live?.end();
    const c = card();
    if (c) {
      c.state = 'done';
      c.result = result;
      const m = resultMaterial(result);
      if (m?.kind === 'text') c.text = m.text;
    }
    return result;
  } catch (err) {
    out.live?.stop();
    closeCard(id);
    if (!isAbort(err) && !controller.signal.aborted) reportError(err, retry);
    return null;
  }
}
