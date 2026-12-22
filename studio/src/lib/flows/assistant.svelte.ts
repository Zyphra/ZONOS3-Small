/**
 * Converse → Assistant: the hands-free turn pipeline (plan, Product design → Converse: Assistant).
 *
 * States: off → listening → hearing → thinking → speaking → listening; `interrupted` is a 600 ms flash that returns
 * to hearing. A user turn (VAD segment, hold-to-talk release or typed text) starts a streamed chat; when the chat is
 * sent a SpeechSocket opens, receives every chat delta, and its audio streams through the global transport. Speaking
 * while the assistant thinks or speaks (barge-in) stops the voice, aborts the chat and closes the socket.
 *
 * Every browser and network dependency is injectable (`AssistantDeps`) so the machine is testable without them.
 */
import type { FrameProcessorOptions } from '@ricky0123/vad-web';
import { ApiError, isAbort } from '../api/client';
import { SpeechSocket, type AudioDone, type SpeechSocketConfig } from '../api/speech-ws';
import { chat, transcribe, type ChatMessage, type ContentPart, type OnDelta, type TextResult } from '../api/text';
import { voiceFields, voiceLabel, type VoiceRef } from '../api/voice-ref';
import { Capture } from '../audio/capture';
import { bytesToBase64 } from '../audio/files';
import { closeMic, openMic } from '../audio/mic';
import { toRate } from '../audio/resample';
import { onStop, streamStart, type StopEvent } from '../audio/transport.svelte';
import { createVad, type VadCallbacks, type VadOptions } from '../audio/vad';
import { wavBlob, wavBytes } from '../audio/wav';
import { reportError } from '../errors';
import { runJob, type JobKind } from '../jobs.svelte';
import { toast } from '../toasts.svelte';
import { defaultVoice } from '../voices.svelte';
import { addNote, clipAudio, createClip, newId, type NewClip } from '../store/clips.svelte';
import { prefs, type ConversePrefs } from '../store/prefs.svelte';
import { stripTags } from '../text/tags';

export type AssistantState = 'off' | 'listening' | 'hearing' | 'thinking' | 'speaking' | 'interrupted';

export const STATE_LABEL: Record<AssistantState, string> = {
  off: 'Paused',
  listening: 'Listening',
  hearing: 'Hearing you',
  thinking: 'Thinking',
  speaking: 'Speaking',
  interrupted: 'Hearing you',
};

/** User turns that carry their audio in the chat request; older ones are sent as their transcript. */
export const AUDIO_TURNS = 4;
/** The visual `interrupted` state lasts this long before `hearing`. */
export const INTERRUPT_FLASH_MS = 600;
/** VAD settings while the assistant speaks: only clear, sustained speech barges in. */
export const SPEAKING_VAD: Partial<FrameProcessorOptions> = { positiveSpeechThreshold: 0.8, minSpeechMs: 300 };
const MIN_SPEECH_MS = 250;
const TURN_RATE = 16000;

export interface Turn {
  id: string;
  role: 'user' | 'assistant';
  created: number;
  /** User: typed text. Assistant: the reply (partial while streaming or when interrupted). */
  text: string;
  /** User audio: its "You said" transcript. */
  heard?: string;
  /** The "You said" transcription is running. */
  hearing?: boolean;
  /** User: the turn was spoken (it has audio). */
  spoken?: boolean;
  /** User: clips attached to the turn. */
  attachments?: string[];
  /** The turn's own `turn` clip, when saved. */
  clipId?: string;
  /** Seconds of the turn's audio. */
  duration?: number;
  interrupted?: boolean;
  failed?: boolean;
  /** End of the user's speech → first chat delta. */
  firstWordMs?: number;
  /** End of the user's speech → first audio frame. */
  firstVoiceMs?: number;
}

/** "0.42 s to first word · 0.61 s to voice" */
export function latencyLine(t: Pick<Turn, 'firstWordMs' | 'firstVoiceMs'>): string {
  const parts: string[] = [];
  if (t.firstWordMs != null) parts.push(`${(t.firstWordMs / 1000).toFixed(2)} s to first word`);
  if (t.firstVoiceMs != null) parts.push(`${(t.firstVoiceMs / 1000).toFixed(2)} s to voice`);
  return parts.join(' · ');
}

/**
 * The chat messages for a conversation. The last AUDIO_TURNS user turns carry their audio (`audioOf`: base64 16 kHz
 * WAVs, the turn's own then its attachments) plus any typed text; older user turns carry their "You said" text (or
 * typed text), or are omitted. Assistant turns carry their text; an interrupted one ends with " …".
 */
export function buildMessages(turns: Turn[], audioOf: (t: Turn) => string[]): ChatMessage[] {
  const recent = new Set(
    turns
      .filter((t) => t.role === 'user')
      .slice(-AUDIO_TURNS)
      .map((t) => t.id),
  );
  const out: ChatMessage[] = [];
  for (const t of turns) {
    if (t.role === 'assistant') {
      const text = t.interrupted ? `${t.text.trim()} …`.trim() : t.text.trim();
      if (text) out.push({ role: 'assistant', content: text });
      continue;
    }
    const typed = t.text.trim();
    if (recent.has(t.id)) {
      const parts: ContentPart[] = audioOf(t).map((data) => ({ type: 'input_audio', input_audio: { format: 'wav', data } }));
      if (typed) parts.push({ type: 'text', text: typed });
      else if (!parts.length && t.heard?.trim()) parts.push({ type: 'text', text: t.heard.trim() });
      if (parts.length) out.push({ role: 'user', content: parts });
    } else {
      const text = [t.heard?.trim(), typed].filter(Boolean).join(' ');
      if (text) out.push({ role: 'user', content: text });
    }
  }
  return out;
}

/** What the machine needs from a speech socket (SpeechSocket satisfies it). */
export interface SocketLike {
  onAudio: (pcm: Float32Array) => void;
  onAudioDone: (done: AudioDone) => void;
  onSessionDone: () => void;
  onError: (err: ApiError) => void;
  onClose: () => void;
  readonly isOpen: boolean;
  feed(text: string): void;
  end(): void;
  close(): void;
}

/** A live output stream (transport LiveHandle). */
export interface LiveLike {
  readonly id: number;
  push(pcm: Float32Array): void;
  end(): void;
  stop(): void;
  setClipId(id: string): void;
}

export interface VadLike {
  start(): Promise<void>;
  pause(): Promise<void>;
  destroy(): Promise<void>;
  setOptions(update: Partial<FrameProcessorOptions>): void;
}

export interface CaptureLike {
  readonly sampleRate: number;
  start(stream: MediaStream): Promise<void>;
  mark(): number;
  slice(from: number, to?: number): Float32Array;
  stop(): void;
}

export interface VoiceConfig {
  config: SpeechSocketConfig;
  /** The provenance params of the voice (audio fields as `{clipId}` refs). */
  params: Record<string, unknown>;
  label: string;
}

export interface AssistantDeps {
  settings(): ConversePrefs & { saveAudio: boolean };
  run<T>(kind: JobKind, label: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T>;
  chat(messages: ChatMessage[], opts: { maxTokens: number }, onDelta: OnDelta, signal: AbortSignal): Promise<TextResult>;
  transcribe(wav: Blob, signal: AbortSignal): Promise<string>;
  openSocket(config: SpeechSocketConfig, signal: AbortSignal): Promise<SocketLike>;
  voice(): Promise<VoiceConfig>;
  stream(label: string): LiveLike;
  onPlaybackStop(fn: (e: StopEvent) => void): () => void;
  /** A clip as a base64 16 kHz WAV (attachments, user turns of a reloaded conversation). */
  clipBase64(clipId: string): Promise<string>;
  saveClip(c: NewClip): Promise<string>;
  addTranscript(clipId: string, text: string): Promise<void>;
  openMic(): Promise<MediaStream>;
  closeMic(stream: MediaStream): void;
  createVad(stream: MediaStream, callbacks: VadCallbacks, opts: VadOptions): Promise<VadLike>;
  createCapture(): CaptureLike;
  resample(pcm: Float32Array, from: number, to: number): Promise<Float32Array>;
  report(err: unknown, retry?: () => void): void;
  now(): number;
}

function voiceParams(ref: VoiceRef): Record<string, unknown> {
  if (ref.kind === 'registered') return { voice: ref.name };
  if (ref.kind === 'clip') return { ref_audio: { clipId: ref.clipId } };
  return {};
}

/** The real browser dependencies. */
export function browserDeps(): AssistantDeps {
  return {
    settings: () => ({ ...prefs.converse, saveAudio: prefs.saveConversationAudio }),
    run: runJob,
    chat: (messages, opts, onDelta, signal) => chat(messages, { maxTokens: opts.maxTokens }, onDelta, signal),
    transcribe: async (wav, signal) => stripTags((await transcribe(wav, { speakerLabels: false }, undefined, signal)).text).trim(),
    openSocket: (config, signal) => SpeechSocket.open(config, { signal }),
    voice: async () => {
      const ref = prefs.converse.voice ?? defaultVoice('harper');
      const style = prefs.converse.style.trim();
      const fields = await voiceFields([ref]);
      return {
        config: { ...fields, ...(style ? { instructions: style } : {}) },
        params: { ...voiceParams(ref), ...(style ? { instructions: style } : {}) },
        label: voiceLabel(ref),
      };
    },
    stream: (label) => streamStart(label),
    onPlaybackStop: onStop,
    clipBase64: async (clipId) => bytesToBase64(new Uint8Array(await (await clipAudio(clipId, 'analysis')).arrayBuffer())),
    saveClip: async (c) => (await createClip(c)).id,
    addTranscript: async (clipId, text) => {
      await addNote(clipId, { kind: 'transcript', text, params: { route: '/v1/audio/transcriptions', speaker_labels: false } });
    },
    openMic,
    closeMic,
    createVad,
    createCapture: () => new Capture(),
    resample: toRate,
    report: reportError,
    now: () => performance.now(),
  };
}

interface LegHandlers {
  onAudio(pcm: Float32Array): void;
  onAudioDone(done: AudioDone): void;
  onSessionDone(): void;
  onFail(err: unknown): void;
}

/**
 * The voice of one reply: a SpeechSocket opened when the chat is sent, fed with each delta once configured. A socket
 * that closes (idle timeout) before the first delta is reopened on the first delta. Runs as a 'speech' job.
 */
class VoiceLeg {
  private sock: SocketLike | null = null;
  private opening = false;
  private pending = '';
  private gotDelta = false;
  private ended = false;
  /** Finished, failed or closed: no more sends or callbacks. */
  private dead = false;
  private signal: AbortSignal | null = null;
  private readonly job = Promise.withResolvers<void>();

  constructor(
    private readonly deps: AssistantDeps,
    private readonly config: SpeechSocketConfig,
    private readonly h: LegHandlers,
  ) {
    // Failures reach the machine through h.onFail.
    this.job.promise.catch(() => {});
    deps
      .run('speech', 'Assistant voice', (signal) => {
        this.signal = signal;
        signal.addEventListener('abort', () => this.fail(new DOMException('The voice was stopped.', 'AbortError')), { once: true });
        this.open();
        return this.job.promise;
      })
      .catch(() => {});
  }

  private open() {
    if (this.dead || !this.signal || this.opening) return;
    this.opening = true;
    this.deps.openSocket(this.config, this.signal).then(
      (sock) => {
        this.opening = false;
        if (this.dead) return sock.close();
        this.sock = sock;
        sock.onAudio = (pcm) => !this.dead && this.h.onAudio(pcm);
        sock.onAudioDone = (d) => !this.dead && this.h.onAudioDone(d);
        sock.onSessionDone = () => this.done();
        sock.onError = (e) => this.fail(e);
        sock.onClose = () => {
          if (this.sock === sock) this.sock = null;
          // Closed (idle timeout) before any text: reopen on the first delta. Closed mid-reply: the voice is lost.
          if (this.gotDelta) this.fail(new ApiError(0, 'The speech connection closed.', { code: 'network' }));
        };
        this.flush();
      },
      (e: unknown) => {
        this.opening = false;
        if (this.gotDelta || isAbort(e)) this.fail(e);
      },
    );
  }

  private flush() {
    if (this.dead) return;
    if (!this.sock?.isOpen) {
      if (this.gotDelta && !this.sock) this.open();
      return;
    }
    if (this.pending) {
      this.sock.feed(this.pending);
      this.pending = '';
    }
    if (this.ended) this.sock.end();
  }

  feed(delta: string) {
    if (this.dead || !delta) return;
    this.gotDelta = true;
    this.pending += delta;
    this.flush();
  }

  /** The chat finished: speak what is buffered; the server then ends the session. An empty reply ends here. */
  end() {
    if (this.dead) return;
    this.ended = true;
    if (this.gotDelta) this.flush();
    else this.done();
  }

  /** Stops the voice now (barge-in): sends session.close and closes. */
  close() {
    if (this.dead) return;
    this.dead = true;
    this.sock?.close();
    this.sock = null;
    this.job.resolve();
  }

  private done() {
    if (this.dead) return;
    this.close();
    this.h.onSessionDone();
  }

  private fail(err: unknown) {
    if (this.dead) return;
    this.dead = true;
    this.sock?.close();
    this.sock = null;
    this.job.reject(err);
    this.h.onFail(err);
  }
}

interface Reply {
  turnId: string;
  ctrl: AbortController;
  leg: VoiceLeg | null;
  live: LiveLike | null;
  endedAt: number;
  chunks: Float32Array[];
  chatDone: boolean;
  audioDone: AudioDone | null;
  sessionDone: boolean;
  voice: VoiceConfig | null;
  sourceClip: Promise<string | null>;
}

export class Assistant {
  state = $state<AssistantState>('off');
  turns = $state<Turn[]>([]);
  /** The open mic stream (the Orb reads its level). */
  stream = $state.raw<MediaStream | null>(null);
  /** The mic is open and listening (hands-free) or ready (hold to talk). */
  running = $state(false);
  starting = $state(false);
  /** Hold to talk: the button or Space is held. */
  holding = $state(false);

  private readonly deps: AssistantDeps;
  private vad: VadLike | null = null;
  private capture: CaptureLike | null = null;
  private reply: Reply | null = null;
  private audio = new Map<string, string>();
  private userClips = new Map<string, Promise<string | null>>();
  private flash = 0;
  private holdFrom: number | null = null;
  private offStop: () => void;

  constructor(deps: Partial<AssistantDeps> = {}) {
    this.deps = { ...browserDeps(), ...deps };
    this.offStop = this.deps.onPlaybackStop((e) => this.onPlaybackStop(e));
  }

  // ------------------------------------------------------------------ mic

  /** Opens the mic for the current mode (hands-free: VAD; hold to talk: capture). Throws MicError. */
  async start(): Promise<void> {
    const s = this.deps.settings();
    if (this.running || this.starting || s.mode === 'type') return;
    this.starting = true;
    let stream: MediaStream | null = null;
    try {
      stream = await this.deps.openMic();
      if (s.mode === 'hands-free') {
        this.vad = await this.deps.createVad(
          stream,
          {
            onSpeechStart: () => this.onVadStart(),
            onSpeechRealStart: () => this.onVadRealStart(),
            onSpeechEnd: (audio) => this.onVadEnd(audio),
            onVADMisfire: () => this.onVadMisfire(),
          },
          this.vadOptions(),
        );
        if (this.state === 'speaking') this.vad.setOptions(SPEAKING_VAD);
        await this.vad.start();
      } else {
        this.capture = this.deps.createCapture();
        await this.capture.start(stream);
      }
      this.stream = stream;
      this.running = true;
      if (this.state === 'off') this.setState('listening');
    } catch (e) {
      void this.vad?.destroy();
      this.vad = null;
      this.capture?.stop();
      this.capture = null;
      if (stream) this.deps.closeMic(stream);
      throw e;
    } finally {
      this.starting = false;
    }
  }

  /** Closes the mic and stops any reply in flight. */
  stop(): void {
    this.cancelReply();
    clearTimeout(this.flash);
    void this.vad?.destroy();
    this.vad = null;
    this.capture?.stop();
    this.capture = null;
    if (this.stream) this.deps.closeMic(this.stream);
    this.stream = null;
    this.running = false;
    this.holding = false;
    this.holdFrom = null;
    this.setState('off');
  }

  /** Stops everything and detaches from the transport (component teardown). */
  destroy(): void {
    this.stop();
    this.offStop();
  }

  private vadOptions(): VadOptions & { minSpeechMs: number } {
    const s = this.deps.settings();
    return {
      positiveSpeechThreshold: s.sensitivity,
      negativeSpeechThreshold: Math.max(0.05, s.sensitivity - 0.15),
      redemptionMs: s.redemptionMs,
      minSpeechMs: MIN_SPEECH_MS,
    };
  }

  /** Re-applies Sensitivity and End-of-turn pause (settings changed). */
  applyVadSettings(): void {
    if (this.vad && this.state !== 'speaking') this.vad.setOptions(this.vadOptions());
  }

  private idle(): AssistantState {
    return this.running ? 'listening' : 'off';
  }

  private setState(next: AssistantState) {
    const prev = this.state;
    if (prev === next) return;
    this.state = next;
    if (next === 'speaking') this.vad?.setOptions(SPEAKING_VAD);
    else if (prev === 'speaking') this.vad?.setOptions(this.vadOptions());
  }

  // ------------------------------------------------------------------ VAD and hold to talk

  onVadStart(): void {
    if (this.state === 'listening') this.setState('hearing');
  }

  /** Confirmed speech: barges in while the assistant thinks or speaks (when "Interrupt by speaking" is on). */
  onVadRealStart(): void {
    if ((this.state === 'thinking' || this.state === 'speaking') && this.deps.settings().interrupt) this.bargeIn();
    else if (this.state === 'listening') this.setState('hearing');
  }

  onVadMisfire(): void {
    if (this.state === 'hearing') this.setState(this.idle());
  }

  /** A finished VAD segment (16 kHz). Only speech heard as a turn (not over the reply) becomes one. */
  onVadEnd(audio: Float32Array): void {
    if (this.state !== 'hearing' && this.state !== 'interrupted') return;
    this.userAudio(audio, this.deps.now());
  }

  /** Hold to talk: press (button or Space). Pressing over a reply interrupts it. */
  async holdStart(): Promise<void> {
    if (this.holding) return;
    this.holding = true;
    if (!this.running) {
      try {
        await this.start();
      } catch (e) {
        this.holding = false;
        throw e;
      }
      if (!this.holding) return;
    }
    if (!this.capture) return;
    this.holdFrom = this.capture.mark();
    if (this.reply) this.bargeIn();
    else this.setState('hearing');
  }

  /** Hold to talk: release; the held audio (resampled to 16 kHz) becomes the turn. */
  async holdEnd(): Promise<void> {
    if (!this.holding) return;
    this.holding = false;
    const from = this.holdFrom;
    this.holdFrom = null;
    const cap = this.capture;
    if (from === null || !cap) return;
    const endedAt = this.deps.now();
    const pcm = cap.slice(from);
    clearTimeout(this.flash);
    if (pcm.length < cap.sampleRate * 0.25) {
      this.setState(this.idle());
      return;
    }
    this.userAudio(await this.deps.resample(pcm, cap.sampleRate, TURN_RATE), endedAt);
  }

  // ------------------------------------------------------------------ turns

  private turn(id: string): Turn | undefined {
    return this.turns.find((t) => t.id === id);
  }

  /** Replaces the conversation (opening a saved one). */
  load(turns: Turn[]): void {
    this.cancelReply();
    this.audio.clear();
    this.userClips.clear();
    this.turns = turns.map((t) => ({ ...t, hearing: false }));
    this.setState(this.idle());
  }

  /** A typed turn, with optional attached clips. Sending over a reply interrupts it. */
  sendText(text: string, clipIds: string[] = []): void {
    const typed = text.trim();
    if (!typed && !clipIds.length) return;
    if (this.reply) this.cancelReply();
    this.turns.push({ id: newId(), role: 'user', created: Date.now(), text: typed, attachments: clipIds.length ? [...clipIds] : undefined });
    void this.respond(this.deps.now());
  }

  /** A spoken turn (16 kHz): saved as a `turn` clip, transcribed in the background, answered at once. */
  userAudio(pcm: Float32Array, endedAt: number): void {
    const id = newId();
    const created = Date.now();
    const duration = pcm.length / TURN_RATE;
    this.turns.push({ id, role: 'user', created, text: '', spoken: true, duration, hearing: true });
    this.audio.set(id, bytesToBase64(wavBytes(pcm, TURN_RATE)));
    const wav = wavBlob(pcm, TURN_RATE);
    const at = new Date(created);
    const clip: Promise<string | null> = this.deps.settings().saveAudio
      ? this.deps
          .saveClip({
            kind: 'turn',
            name: `You · ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
            blob: wav,
            mime: 'audio/wav',
            pcm,
            sr: TURN_RATE,
            provenance: { route: 'converse', params: { role: 'user' }, role: 'user' },
          })
          .then(
            (clipId) => {
              const t = this.turn(id);
              if (t) t.clipId = clipId;
              return clipId;
            },
            (e: unknown) => {
              this.deps.report(e);
              return null;
            },
          )
      : Promise.resolve(null);
    this.userClips.set(id, clip);
    this.deps
      .run('transcribe', 'You said', (signal) => this.deps.transcribe(wav, signal))
      .then(
        async (text) => {
          const t = this.turn(id);
          if (t) {
            t.heard = text;
            t.hearing = false;
          }
          const clipId = await clip;
          if (clipId && text) await this.deps.addTranscript(clipId, text);
        },
        (e: unknown) => {
          const t = this.turn(id);
          if (t) t.hearing = false;
          this.deps.report(e);
        },
      );
    void this.respond(endedAt);
  }

  private async userAudioOf(t: Turn): Promise<string[]> {
    const out: string[] = [];
    const own = this.audio.get(t.id);
    if (own) out.push(own);
    else if (t.spoken && t.clipId) {
      try {
        out.push(await this.deps.clipBase64(t.clipId));
      } catch {
        // The clip is gone: the transcript stands in.
      }
    }
    for (const clipId of t.attachments ?? []) {
      try {
        out.push(await this.deps.clipBase64(clipId));
      } catch (e) {
        this.deps.report(e);
      }
    }
    return out;
  }

  private async messages(): Promise<ChatMessage[]> {
    const snapshot = $state.snapshot(this.turns) as Turn[];
    const recent = snapshot.filter((t) => t.role === 'user').slice(-AUDIO_TURNS);
    const audio = new Map(await Promise.all(recent.map(async (t) => [t.id, await this.userAudioOf(t)] as const)));
    return buildMessages(snapshot, (t) => audio.get(t.id) ?? []);
  }

  private async respond(endedAt: number): Promise<void> {
    const s = this.deps.settings();
    const turnId = newId();
    const lastUser = [...this.turns].reverse().find((t) => t.role === 'user');
    this.turns.push({ id: turnId, role: 'assistant', created: Date.now(), text: '' });
    clearTimeout(this.flash);
    const cur: Reply = {
      turnId,
      ctrl: new AbortController(),
      leg: null,
      live: null,
      endedAt,
      chunks: [],
      chatDone: false,
      audioDone: null,
      sessionDone: false,
      voice: null,
      sourceClip: (lastUser && this.userClips.get(lastUser.id)) ?? Promise.resolve(lastUser?.clipId ?? null),
    };
    this.reply = cur;
    this.setState('thinking');
    let messages: ChatMessage[];
    try {
      const [msgs, voice] = await Promise.all([this.messages(), s.textOnly ? null : this.deps.voice()]);
      messages = msgs;
      cur.voice = voice;
    } catch (e) {
      if (this.reply === cur) this.failReply(cur, e);
      return;
    }
    if (this.reply !== cur) return;
    if (cur.voice) cur.leg = this.openLeg(cur, cur.voice.config);
    try {
      const res = await this.deps.run('chat', 'Assistant reply', (signal) => {
        signal.addEventListener('abort', () => cur.ctrl.abort(), { once: true });
        if (signal.aborted) cur.ctrl.abort();
        return this.deps.chat(messages, { maxTokens: s.maxTokens }, (delta, text) => this.onDelta(cur, delta, text), cur.ctrl.signal);
      });
      if (this.reply !== cur) return;
      const t = this.turn(turnId);
      if (t) t.text = res.text;
      cur.chatDone = true;
      if (cur.leg) cur.leg.end();
      else this.finishReply(cur);
    } catch (e) {
      if (this.reply === cur) this.failReply(cur, e);
    }
  }

  private onDelta(cur: Reply, delta: string, text: string) {
    if (this.reply !== cur) return;
    const t = this.turn(cur.turnId);
    if (t) {
      if (t.firstWordMs == null) t.firstWordMs = Math.max(0, this.deps.now() - cur.endedAt);
      t.text = text;
    }
    cur.leg?.feed(delta);
  }

  private openLeg(cur: Reply, config: SpeechSocketConfig): VoiceLeg {
    return new VoiceLeg(this.deps, config, {
      onAudio: (pcm) => {
        if (this.reply !== cur) return;
        if (!cur.live) {
          const t = this.turn(cur.turnId);
          if (t && t.firstVoiceMs == null) t.firstVoiceMs = Math.max(0, this.deps.now() - cur.endedAt);
          cur.live = this.deps.stream('Assistant');
          this.setState('speaking');
        }
        cur.chunks.push(pcm);
        cur.live.push(pcm);
      },
      onAudioDone: (done) => {
        if (this.reply !== cur) return;
        cur.audioDone = done;
        cur.live?.end();
        void this.saveReply(cur);
      },
      onSessionDone: () => {
        if (this.reply !== cur) return;
        cur.sessionDone = true;
        // No audio came (an empty reply): nothing will end playback.
        if (!cur.live) this.finishReply(cur);
      },
      onFail: (err) => {
        if (this.reply !== cur) return;
        if (isAbort(err)) {
          // Stop all (the job was cancelled): stop the whole reply.
          this.interruptReply(cur, this.idle());
          return;
        }
        // The voice failed; the text reply carries on.
        cur.leg = null;
        cur.live?.end();
        this.deps.report(err);
        if (cur.chatDone && !cur.live) this.finishReply(cur);
      },
    });
  }

  private async saveReply(cur: Reply) {
    const s = this.deps.settings();
    if (!s.saveAudio || !cur.chunks.length || !cur.voice) return;
    const length = cur.chunks.reduce((n, c) => n + c.length, 0);
    const pcm = new Float32Array(length);
    let at = 0;
    for (const c of cur.chunks) {
      pcm.set(c, at);
      at += c.length;
    }
    const t = this.turn(cur.turnId);
    const text = t?.text ?? '';
    const source = await cur.sourceClip;
    try {
      const clipId = await this.deps.saveClip({
        kind: 'turn',
        blob: wavBlob(pcm, 44100),
        mime: 'audio/wav',
        pcm,
        sr: 44100,
        provenance: {
          route: '/v1/audio/speech/stream',
          params: { ...cur.voice.params, input: text, response_format: 'pcm', sample_rate: 44100 },
          voice: cur.voice.label,
          ttfaMs: t?.firstVoiceMs ?? null,
          finishReason: cur.audioDone?.finishReason,
          usage: cur.audioDone?.usage ?? undefined,
          role: 'assistant',
        },
        sources: source ? [source] : [],
      });
      const now = this.turn(cur.turnId);
      if (now) now.clipId = clipId;
      cur.live?.setClipId(clipId);
    } catch (e) {
      this.deps.report(e);
    }
  }

  private onPlaybackStop(e: StopEvent) {
    const cur = this.reply;
    if (!cur?.live || e.source !== cur.live.id) return;
    if (e.reason === 'ended') this.finishReply(cur);
    // Stopped from the transport (Esc, other playback): the reply ends where it is.
    else this.interruptReply(cur, this.idle());
  }

  private finishReply(cur: Reply) {
    if (this.reply !== cur) return;
    this.reply = null;
    cur.leg?.close();
    this.setState(this.holding ? 'hearing' : this.idle());
  }

  private failReply(cur: Reply, err: unknown) {
    this.reply = null;
    cur.leg?.close();
    cur.live?.stop();
    const t = this.turn(cur.turnId);
    if (t) {
      if (t.text) t.interrupted = true;
      else t.failed = true;
    }
    this.setState(this.idle());
    if (!isAbort(err)) this.deps.report(err, () => this.retry(cur.turnId));
  }

  private retry(turnId: string) {
    if (this.reply) return;
    const i = this.turns.findIndex((t) => t.id === turnId);
    if (i >= 0 && this.turns[i].failed) this.turns.splice(i, 1);
    void this.respond(this.deps.now());
  }

  /** Stops the reply in flight: voice, chat and socket; the turn keeps its partial text and is marked interrupted. */
  private interruptReply(cur: Reply, next: AssistantState) {
    if (this.reply !== cur) return;
    this.reply = null;
    cur.live?.stop();
    cur.ctrl.abort();
    cur.leg?.close();
    const t = this.turn(cur.turnId);
    if (t) t.interrupted = true;
    this.setState(next);
  }

  private cancelReply() {
    if (this.reply) this.interruptReply(this.reply, this.idle());
  }

  /** Barge-in: stop the voice and the chat in one go, flash `interrupted`, then hear the user. */
  bargeIn(): void {
    const cur = this.reply;
    if (!cur) return;
    this.interruptReply(cur, 'interrupted');
    clearTimeout(this.flash);
    this.flash = window.setTimeout(() => {
      if (this.state === 'interrupted') this.setState('hearing');
    }, INTERRUPT_FLASH_MS);
  }

  /** "Use headphones…" once per device, on the first hands-free start. */
  static headphonesHint(): void {
    if (prefs.headphonesHintShown) return;
    prefs.headphonesHintShown = true;
    toast('Use headphones so the assistant doesn’t hear itself.');
  }
}
