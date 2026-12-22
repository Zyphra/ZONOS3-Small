import { ApiError, postForm, postJson } from './client';
import { S16Decoder, b64ToBytes } from './pcm';
import { sseEvents } from './sse';

/** Sampling fields every model route accepts; omitted fields use the route's server defaults. */
export interface Sampling {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  repetition_penalty?: number;
}

/** Token counts as reported by the server (`input_tokens`, `output_tokens`, `total_tokens`, …). */
export type Usage = Record<string, number>;

export interface AudioResult {
  pcm: Float32Array;
  sampleRate: 44100;
  finishReason: string;
  usage: Usage | null;
  /** Request start to the first audio delta, or null when no audio arrived. */
  ttfaMs: number | null;
  totalMs: number;
}

export type AudioPath = '/v1/audio/speech' | '/v1/audio/generations';

export interface ContinueFields extends Sampling {
  max_seconds: number;
  seed?: number;
  max_new_tokens?: number;
}

export const STREAM_FIELDS = { response_format: 'pcm', sample_rate: 44100, stream: true, stream_format: 'sse' } as const;

type AudioEvent =
  | { type: 'speech.audio.delta'; audio: string }
  | { type: 'speech.audio.done'; usage?: Record<string, unknown>; finish_reason?: string };

/** Keeps only the numeric entries of a server usage object. */
export function toUsage(u: unknown): Usage | null {
  if (!u || typeof u !== 'object') return null;
  const out: Usage = {};
  for (const [k, v] of Object.entries(u)) if (typeof v === 'number') out[k] = v;
  return out;
}

/** Growing float buffer with capacity doubling. */
class PcmBuffer {
  private buf = new Float32Array(44100);
  private len = 0;

  push(x: Float32Array) {
    if (this.len + x.length > this.buf.length) {
      let cap = this.buf.length * 2;
      while (cap < this.len + x.length) cap *= 2;
      const next = new Float32Array(cap);
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
    }
    this.buf.set(x, this.len);
    this.len += x.length;
  }

  result(): Float32Array {
    return this.buf.slice(0, this.len);
  }
}

async function readAudio(
  res: Response,
  t0: number,
  onChunk: ((pcm: Float32Array) => void) | undefined,
): Promise<AudioResult> {
  const dec = new S16Decoder();
  const out = new PcmBuffer();
  let ttfaMs: number | null = null;
  for await (const ev of sseEvents<AudioEvent>(res)) {
    if (ev.type === 'speech.audio.delta') {
      if (ttfaMs === null) ttfaMs = performance.now() - t0;
      const pcm = dec.push(b64ToBytes(ev.audio));
      if (!pcm.length) continue;
      out.push(pcm);
      onChunk?.(pcm);
    } else if (ev.type === 'speech.audio.done') {
      return {
        pcm: out.result(),
        sampleRate: 44100,
        finishReason: ev.finish_reason ?? 'stop',
        usage: toUsage(ev.usage),
        ttfaMs,
        totalMs: performance.now() - t0,
      };
    }
  }
  throw new ApiError(0, 'The audio stream ended before it was complete.', { code: 'incomplete' });
}

/** Streams PCM from a JSON audio route; the streaming fields are forced, every other body field is sent as given. */
export async function streamAudio(
  path: AudioPath,
  body: Record<string, unknown>,
  onChunk?: (pcm: Float32Array) => void,
  signal?: AbortSignal,
): Promise<AudioResult> {
  const t0 = performance.now();
  const res = await postJson(path, { ...body, ...STREAM_FIELDS }, signal);
  return readAudio(res, t0, onChunk);
}

/** `/v1/audio/continuations`: continues `file` (multipart) and streams the new audio only. */
export async function continueAudio(
  file: Blob,
  fields: ContinueFields,
  onChunk?: (pcm: Float32Array) => void,
  signal?: AbortSignal,
): Promise<AudioResult> {
  const form = new FormData();
  form.append('file', file, 'source.wav');
  for (const [k, v] of Object.entries({ ...fields, ...STREAM_FIELDS })) if (v != null) form.append(k, String(v));
  const t0 = performance.now();
  const res = await postForm('/v1/audio/continuations', form, signal);
  return readAudio(res, t0, onChunk);
}
