import { getContext } from './context';

const RING_SECONDS = 120;

/** A fixed-size ring of samples addressed by absolute sample index (samples written since the start). */
export class Ring {
  private data: Float32Array;
  /** Samples written so far. */
  total = 0;

  constructor(readonly capacity: number) {
    this.data = new Float32Array(capacity);
  }

  write(chunk: Float32Array): void {
    let src = chunk;
    if (src.length > this.capacity) {
      this.total += src.length - this.capacity;
      src = src.subarray(src.length - this.capacity);
    }
    const at = this.total % this.capacity;
    const first = Math.min(src.length, this.capacity - at);
    this.data.set(src.subarray(0, first), at);
    this.data.set(src.subarray(first), 0);
    this.total += src.length;
  }

  /** Samples [from, to) still held, clamped to what the ring holds. */
  slice(from: number, to = this.total): Float32Array {
    const lo = Math.max(from, this.total - this.capacity, 0);
    const hi = Math.min(to, this.total);
    if (hi <= lo) return new Float32Array(0);
    const out = new Float32Array(hi - lo);
    const a = lo % this.capacity;
    const first = Math.min(out.length, this.capacity - a);
    out.set(this.data.subarray(a, a + first));
    out.set(this.data.subarray(0, out.length - first), first);
    return out;
  }
}

/**
 * Full-rate microphone capture into a 120 s ring on the shared context. `mark()` names "now" as a sample index;
 * `slice(from, to)` returns the audio between two marks.
 */
export class Capture {
  sampleRate = 0;
  private ring: Ring | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;

  async start(stream: MediaStream): Promise<void> {
    this.stop();
    const ctx = getContext();
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
    if (ctx.state !== 'running') await ctx.resume();
    this.sampleRate = ctx.sampleRate;
    const ring = new Ring(Math.round(RING_SECONDS * ctx.sampleRate));
    this.ring = ring;
    this.source = ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(ctx, 'zs-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => ring.write(e.data);
    this.source.connect(this.node);
  }

  /** The current position as an absolute sample index. */
  mark(): number {
    return this.ring?.total ?? 0;
  }

  /** Samples from mark `from` to mark `to` (default now); older audio than 120 s is gone. */
  slice(from: number, to?: number): Float32Array {
    return this.ring?.slice(from, to) ?? new Float32Array(0);
  }

  stop(): void {
    if (this.node) this.node.port.onmessage = null;
    this.source?.disconnect();
    this.node?.disconnect();
    this.source = null;
    this.node = null;
  }
}
