/**
 * Cross-workspace handoff: "open" instruments and Remix put an intent here and navigate; the target workspace
 * consumes it (applies it to its doc, then clears it). Dialogues are created as docs instead (lib/dialogue.ts).
 */
import { go } from '../app/nav';
import type { VoiceRef } from './api/voice-ref';
import type { Region } from './store/types';
import type { Sampling, VariationState } from './variation';

export interface SpeakIntent {
  /** Replaces the script (or is appended at the caret when `insert`). */
  script?: string;
  insert?: boolean;
  voiceRefs?: VoiceRef[];
  instructions?: string;
  /** Name of the clip the instructions were matched from (shown as a chip). */
  instructionsFrom?: string;
  pauses?: boolean;
  /** Locks the seed to this value. */
  seed?: number;
  variation?: VariationState;
  sampling?: Sampling;
  variations?: number;
  maxSeconds?: number | null;
}

export interface SoundIntent {
  tab: 'generate' | 'continue';
  prompt?: string;
  sourceClipId?: string;
  maxSeconds?: number;
  seed?: number;
  sampling?: Sampling;
}

export interface TextIntent {
  text: string;
  /** Run Continue right after loading the text. */
  continue?: boolean;
}

export interface VoicesIntent {
  clipId: string;
  region?: Region;
  refText?: string;
  description?: string;
}

export const handoff = $state<{
  speak: SpeakIntent | null;
  sound: SoundIntent | null;
  text: TextIntent | null;
  voices: VoicesIntent | null;
}>({ speak: null, sound: null, text: null, voices: null });

export function openSpeak(intent: SpeakIntent) {
  handoff.speak = intent;
  go('/speak');
}

export function openSound(intent: SoundIntent) {
  handoff.sound = intent;
  go(intent.sourceClipId && intent.tab === 'continue' ? `/sound?source=${intent.sourceClipId}` : '/sound');
}

export function openText(intent: TextIntent) {
  handoff.text = intent;
  go('/text');
}

/** Opens Voices with the New voice dialog for a clip (Make voice…, Save as voice, drops). */
export function openNewVoice(intent: VoicesIntent) {
  handoff.voices = intent;
  go(`/voices?new=${intent.clipId}`);
}

export function openListen(clipId: string, tab?: 'transcribe' | 'translate' | 'describe' | 'ask' | 'notes') {
  go(`/listen/${clipId}${tab ? `?tab=${tab}` : ''}`);
}
