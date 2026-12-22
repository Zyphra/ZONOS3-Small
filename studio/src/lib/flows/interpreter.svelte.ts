/**
 * Converse → Interpreter (plan, Product design → Converse: Interpreter): two people, two languages. Tapping a side's
 * button captures that person at full rate until the VAD hears the end of speech (or a second tap). The utterance
 * becomes a `turn` clip; it is transcribed for the speaker's half and translated for the other half, and the
 * translation is spoken in the speaker's voice: their own recent utterances ("My voice"), a registered voice, or
 * the default voice.
 */
import { streamAudio, type AudioResult } from '../api/audio';
import { transcribe, translate } from '../api/text';
import { voiceFields, voiceLabel, type VoiceFields, type VoiceRef } from '../api/voice-ref';
import { Capture } from '../audio/capture';
import { blobToDataUrl } from '../audio/files';
import { closeMic, openMic } from '../audio/mic';
import { toRate } from '../audio/resample';
import { onStop, streamStart, type LiveHandle } from '../audio/transport.svelte';
import { createVad, type Vad } from '../audio/vad';
import { wavBlob } from '../audio/wav';
import { reportError } from '../errors';
import { runJob } from '../jobs.svelte';
import { clipPcm, createClip, newId } from '../store/clips.svelte';
import { prefs } from '../store/prefs.svelte';
import { stripTags } from '../text/tags';

export type Side = 0 | 1;
export type VoiceMode = 'mine' | 'registered' | 'default';

export interface HalfSettings {
  /** English language name (what the translation route receives). */
  language: string;
  voiceMode: VoiceMode;
  /** The registered voice for `voiceMode: 'registered'`. */
  voice: VoiceRef;
}

export interface Utterance {
  id: string;
  side: Side;
  created: number;
  /** Seconds. */
  duration: number;
  /** The `turn` clip, when saved. */
  clipId?: string;
  /** The language it was translated into. */
  target: string;
  /** undefined: running; null: failed. */
  transcript?: string | null;
  translation?: string | null;
}

export interface InterpreterData {
  halves: [HalfSettings, HalfSettings];
  utterances: Utterance[];
}

/** "My voice" uses at most this many seconds of the speaker's latest utterances. */
export const MY_VOICE_SECONDS = 20;
/** A shorter "My voice" reference falls back to the default voice. */
export const MIN_REFERENCE_SECONDS = 1;
const RATE = 44100;

export function newInterpreterData(): InterpreterData {
  return {
    halves: [
      { language: 'Spanish', voiceMode: 'mine', voice: { kind: 'default' } },
      { language: 'English', voiceMode: 'mine', voice: { kind: 'default' } },
    ],
    utterances: [],
  };
}

/**
 * The "My voice" reference: the speaker's latest utterances (newest first) while their total stays within
 * `maxSeconds`, in chronological order. The newest alone is cut to `maxSeconds`. `ref_text` joins their transcripts
 * when every one has one.
 */
export function pickReference(
  utterances: Utterance[],
  side: Side,
  maxSeconds = MY_VOICE_SECONDS,
): { utterances: Utterance[]; seconds: number; text: string | null } {
  const own = utterances.filter((u) => u.side === side);
  const picked: Utterance[] = [];
  let seconds = 0;
  for (let i = own.length - 1; i >= 0; i--) {
    const d = own[i].duration;
    if (!picked.length) {
      picked.push(own[i]);
      seconds = Math.min(d, maxSeconds);
      continue;
    }
    if (seconds + d > maxSeconds) break;
    picked.unshift(own[i]);
    seconds += d;
  }
  const texts = picked.map((u) => u.transcript?.trim() ?? '');
  return { utterances: picked, seconds, text: picked.length && texts.every(Boolean) ? texts.join(' ') : null };
}

export class InterpreterSession {
  /** The side capturing now. */
  capturing = $state<Side | null>(null);
  /** A side whose mic is opening. */
  starting = $state<Side | null>(null);
  /** A translation is being spoken. */
  playing = $state(false);

  private stream: MediaStream | null = null;
  private capture: Capture | null = null;
  private vad: Vad | null = null;
  private vadLoading: Promise<Vad | null> | null = null;
  private from = 0;
  private pcm = new Map<string, Float32Array>();
  private live: LiveHandle | null = null;
  private offStop = onStop((e) => {
    if (this.live && e.source === this.live.id) {
      this.live = null;
      this.playing = false;
    }
  });

  constructor(private readonly data: () => InterpreterData | null) {}

  /** A side's talk button: stops playback if a translation is playing; else starts or finishes that side. */
  async tap(side: Side): Promise<void> {
    if (this.playing) {
      this.live?.stop();
      this.live = null;
      this.playing = false;
      return;
    }
    if (this.starting !== null) return;
    if (this.capturing === side) return this.finish();
    if (this.capturing !== null) await this.finish();
    await this.begin(side);
  }

  private async begin(side: Side) {
    this.starting = side;
    try {
      if (!this.stream) {
        const stream = await openMic();
        const capture = new Capture();
        await capture.start(stream);
        this.stream = stream;
        this.capture = capture;
      }
      this.from = this.capture!.mark();
      this.capturing = side;
    } finally {
      this.starting = null;
    }
    // The VAD only listens for the end of speech; it loads on the first utterance.
    this.vadLoading ??= this.loadVad();
    const vad = await this.vadLoading;
    if (vad && this.capturing === side) await vad.start();
  }

  private async loadVad(): Promise<Vad | null> {
    if (!this.stream) return null;
    try {
      const s = prefs.converse;
      this.vad = await createVad(
        this.stream,
        { onSpeechEnd: () => void (this.capturing !== null && this.finish()) },
        {
          positiveSpeechThreshold: s.sensitivity,
          negativeSpeechThreshold: Math.max(0.05, s.sensitivity - 0.15),
          redemptionMs: s.redemptionMs,
        },
      );
      return this.vad;
    } catch (e) {
      // Without the VAD a second tap still ends the utterance.
      reportError(e);
      return null;
    }
  }

  /** Ends the current capture and runs the utterance. */
  async finish(): Promise<void> {
    const side = this.capturing;
    const cap = this.capture;
    if (side === null || !cap) return;
    this.capturing = null;
    void this.vad?.pause();
    const raw = cap.slice(this.from);
    if (raw.length < cap.sampleRate * 0.3) return;
    const pcm = await toRate(raw, cap.sampleRate, RATE);
    void this.utterance(side, pcm);
  }

  private async utterance(side: Side, pcm: Float32Array) {
    const data = this.data();
    if (!data) return;
    const other: Side = side === 0 ? 1 : 0;
    const target = data.halves[other].language;
    const own = data.halves[side].language;
    const id = newId();
    data.utterances.push({ id, side, created: Date.now(), duration: pcm.length / RATE, target });
    this.pcm.set(id, pcm);
    const u = () => this.data()?.utterances.find((x) => x.id === id);

    const clip = prefs.saveConversationAudio
      ? createClip({
          kind: 'turn',
          name: `${own} · ${new Date().toTimeString().slice(0, 5)}`,
          blob: wavBlob(pcm, RATE),
          mime: 'audio/wav',
          pcm,
          sr: RATE,
          provenance: { route: 'interpreter', params: { language: own, target }, role: 'user' },
        }).then(
          (meta) => {
            const x = u();
            if (x) x.clipId = meta.id;
            return meta.id;
          },
          (e: unknown) => {
            reportError(e);
            return null;
          },
        )
      : Promise.resolve(null);

    const analysis = wavBlob(await toRate(pcm, RATE, 16000), 16000);
    const heard = runJob('transcribe', `Interpreter · ${own}`, (signal) => transcribe(analysis, { speakerLabels: false }, undefined, signal)).then(
      (r) => {
        const x = u();
        if (x) x.transcript = stripTags(r.text).trim();
      },
      (e: unknown) => {
        const x = u();
        if (x) x.transcript = null;
        reportError(e);
      },
    );
    let translation: string;
    try {
      translation = (await runJob('translate', `Interpreter · ${target}`, (signal) => translate(analysis, target, signal))).text.trim();
      const x = u();
      if (x) x.translation = translation;
    } catch (e) {
      const x = u();
      if (x) x.translation = null;
      reportError(e);
      return;
    }
    if (!translation) return;
    // "My voice" sends the transcripts as ref_text, so wait for this one.
    await heard;
    await this.speak(side, translation, target, await clip);
  }

  private async voice(side: Side): Promise<{ fields: VoiceFields; params: Record<string, unknown>; label: string }> {
    const data = this.data()!;
    const half = data.halves[side];
    if (half.voiceMode === 'registered') {
      return { fields: await voiceFields([half.voice]), params: half.voice.kind === 'registered' ? { voice: half.voice.name } : {}, label: voiceLabel(half.voice) };
    }
    if (half.voiceMode === 'default') return { fields: {}, params: {}, label: 'Default' };
    const ref = pickReference($state.snapshot(data.utterances) as Utterance[], side);
    if (ref.seconds < MIN_REFERENCE_SECONDS) return { fields: {}, params: {}, label: 'Default' };
    const parts: Float32Array[] = [];
    for (const x of ref.utterances) {
      let pcm = this.pcm.get(x.id);
      if (!pcm && x.clipId) {
        try {
          const c = await clipPcm(x.clipId);
          pcm = await toRate(c.pcm, c.sr, RATE);
        } catch {
          pcm = undefined;
        }
      }
      if (pcm) parts.push(pcm);
    }
    const total = Math.min(Math.round(ref.seconds * RATE), parts.reduce((n, p) => n + p.length, 0));
    if (total < MIN_REFERENCE_SECONDS * RATE) return { fields: {}, params: {}, label: 'Default' };
    const joined = new Float32Array(total);
    let at = 0;
    for (const p of parts) {
      const n = Math.min(p.length, total - at);
      joined.set(p.subarray(0, n), at);
      at += n;
      if (at >= total) break;
    }
    const fields: VoiceFields = { ref_audio: await blobToDataUrl(wavBlob(joined, RATE)) };
    if (ref.text) fields.ref_text = ref.text;
    const clipIds = ref.utterances.map((x) => x.clipId).filter((c): c is string => !!c);
    return { fields, params: { ref_audio: { clipIds }, ...(ref.text ? { ref_text: ref.text } : {}) }, label: 'My voice' };
  }

  private async speak(side: Side, text: string, language: string, sourceClip: string | null) {
    // Assigned from the audio callback (a holder keeps TypeScript from narrowing it to null).
    const out: { live: LiveHandle | null } = { live: null };
    try {
      const voice = await this.voice(side);
      const body = { input: text, ...voice.fields };
      const result: AudioResult = await runJob('speech', `Interpreter · speak ${language}`, (signal) =>
        streamAudio(
          '/v1/audio/speech',
          body,
          (pcm) => {
            if (!out.live) {
              out.live = streamStart(`Interpreter · ${language}`);
              this.live = out.live;
              this.playing = true;
            }
            out.live.push(pcm);
          },
          signal,
        ),
      );
      out.live?.end();
      if (!prefs.saveConversationAudio || !result.pcm.length) return;
      const meta = await createClip({
        kind: 'speech',
        blob: wavBlob(result.pcm, result.sampleRate),
        mime: 'audio/wav',
        pcm: result.pcm,
        sr: result.sampleRate,
        provenance: {
          route: '/v1/audio/speech',
          params: { input: text, ...voice.params, response_format: 'pcm', sample_rate: 44100 },
          voice: voice.label,
          ttfaMs: result.ttfaMs,
          finishReason: result.finishReason,
          usage: result.usage ?? undefined,
        },
        sources: sourceClip ? [sourceClip] : [],
      });
      out.live?.setClipId(meta.id);
    } catch (e) {
      out.live?.stop();
      reportError(e);
    }
  }

  /** Releases the mic and stops capture and playback. */
  destroy(): void {
    this.offStop();
    this.capturing = null;
    this.live?.stop();
    void this.vad?.destroy();
    this.vad = null;
    this.vadLoading = null;
    this.capture?.stop();
    this.capture = null;
    if (this.stream) closeMic(this.stream);
    this.stream = null;
  }
}
