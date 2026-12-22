import { ApiError, fromBody } from './client';
import { toUsage, type Sampling, type Usage } from './audio';
import { S16Decoder } from './pcm';

/** `session.config` fields of `WS /v1/audio/speech/stream`; the socket always asks for 44.1 kHz PCM. */
export interface SpeechSocketConfig extends Sampling {
  voice?: string;
  ref_audio?: string;
  ref_text?: string;
  references?: { voice?: string; audio?: string; text?: string }[];
  instructions?: string;
  max_seconds?: number;
  seed?: number;
}

export interface AudioDone {
  finishReason: string;
  usage: Usage | null;
  utteranceIndex: number;
}

type ServerMessage =
  | { type: 'session.configured'; session_id: string; response_format: string; sample_rate: number }
  | { type: 'audio.start'; utterance_index: number; format: string; sample_rate: number }
  | { type: 'audio.done'; utterance_index: number; usage?: unknown; finish_reason?: string }
  | { type: 'session.done'; utterance_index: number }
  | { type: 'error'; error: unknown };

/**
 * Incremental-text TTS over the studio's same-origin WebSocket. `open` resolves once the server answers
 * `session.configured`, so `feed` never races the config. Binary frames are decoded as s16 PCM into `onAudio`.
 */
export class SpeechSocket {
  onAudio: (pcm: Float32Array) => void = () => {};
  onAudioDone: (done: AudioDone) => void = () => {};
  onSessionDone: () => void = () => {};
  onError: (err: ApiError) => void = () => {};
  onClose: () => void = () => {};

  private dec = new S16Decoder();
  private closed = false;

  private constructor(private ws: WebSocket) {}

  static open(config: SpeechSocketConfig, opts: { signal?: AbortSignal; url?: string } = {}): Promise<SpeechSocket> {
    const url =
      opts.url ?? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/v1/audio/speech/stream`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const sock = new SpeechSocket(ws);
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        opts.signal?.removeEventListener('abort', onAbort);
        sock.close();
        reject(err);
      };
      const onAbort = () => fail(new DOMException('The speech connection was aborted.', 'AbortError'));
      if (opts.signal?.aborted) return onAbort();
      opts.signal?.addEventListener('abort', onAbort, { once: true });

      ws.onopen = () => ws.send(JSON.stringify({ type: 'session.config', ...config, response_format: 'pcm', sample_rate: 44100 }));
      ws.onmessage = (e: MessageEvent) => {
        if (typeof e.data !== 'string') {
          const pcm = sock.dec.push(new Uint8Array(e.data as ArrayBuffer));
          if (pcm.length) sock.onAudio(pcm);
          return;
        }
        const msg = JSON.parse(e.data) as ServerMessage;
        switch (msg.type) {
          case 'session.configured':
            if (!settled) {
              settled = true;
              opts.signal?.removeEventListener('abort', onAbort);
              resolve(sock);
            }
            break;
          case 'audio.start':
            sock.dec.reset();
            break;
          case 'audio.done':
            sock.onAudioDone({
              finishReason: msg.finish_reason ?? 'stop',
              usage: toUsage(msg.usage),
              utteranceIndex: msg.utterance_index,
            });
            break;
          case 'session.done':
            sock.onSessionDone();
            break;
          case 'error': {
            const err = fromBody(400, msg);
            if (settled) sock.onError(err);
            else fail(err);
            break;
          }
        }
      };
      ws.onerror = () => fail(new ApiError(0, 'The speech connection closed.', { code: 'network' }));
      ws.onclose = () => {
        sock.closed = true;
        if (!settled) fail(new ApiError(0, 'The speech connection closed.', { code: 'network' }));
        else sock.onClose();
      };
    });
  }

  get isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN;
  }

  /** Appends text to the current utterance. */
  feed(text: string) {
    if (text && this.isOpen) this.ws.send(JSON.stringify({ type: 'input.text', text }));
  }

  /** Ends the utterance; the server answers `audio.done` then `session.done`, and the socket stays open. */
  end() {
    if (this.isOpen) this.ws.send(JSON.stringify({ type: 'input.done' }));
  }

  /** Cancels any running utterance and closes. */
  close() {
    if (this.isOpen) this.ws.send(JSON.stringify({ type: 'session.close' }));
    this.closed = true;
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) this.ws.close();
  }
}
