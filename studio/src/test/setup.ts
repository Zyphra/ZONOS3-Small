/**
 * Test environment: IndexedDB from fake-indexeddb, and the browser APIs happy-dom lacks (matchMedia, AudioContext,
 * OfflineAudioContext). FakeAudioContext has a settable `currentTime`, and its buffer sources record every
 * `start(at)` into `ctx.started` so scheduling can be asserted.
 */
import 'fake-indexeddb/auto';

if (typeof globalThis.matchMedia !== 'function') {
  globalThis.matchMedia = ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList) as typeof matchMedia;
}

type FakeBuffer = {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  duration: number;
  getChannelData(i: number): Float32Array;
  copyToChannel(src: Float32Array, ch: number): void;
};

function makeBuffer(channels: number, length: number, sampleRate: number): FakeBuffer {
  const data = Array.from({ length: channels }, () => new Float32Array(length));
  return {
    numberOfChannels: channels,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData: (i: number) => data[i],
    copyToChannel: (src: Float32Array, ch: number) => data[ch].set(src.subarray(0, length)),
  };
}

const node = () => ({ connect() {}, disconnect() {} });

export class FakeAudioContext {
  sampleRate = 44100;
  state = 'running';
  currentTime = 0;
  destination = {};
  started: { at: number; duration: number }[] = [];

  createGain() {
    return { ...node(), gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {} } };
  }

  createBufferSource() {
    const ctx = this;
    const src = {
      ...node(),
      buffer: null as FakeBuffer | null,
      onended: null as null | (() => void),
      start(at = 0) {
        ctx.started.push({ at, duration: src.buffer?.duration ?? 0 });
      },
      stop() {},
      addEventListener(type: string, fn: () => void) {
        if (type === 'ended') src.onended = fn;
      },
      removeEventListener() {},
    };
    return src;
  }

  createBuffer(channels: number, length: number, sampleRate: number) {
    return makeBuffer(channels, length, sampleRate);
  }

  createAnalyser() {
    return {
      ...node(),
      fftSize: 2048,
      frequencyBinCount: 1024,
      getFloatTimeDomainData(a: Float32Array) {
        a.fill(0);
      },
      getByteTimeDomainData(a: Uint8Array) {
        a.fill(128);
      },
      getByteFrequencyData(a: Uint8Array) {
        a.fill(0);
      },
    };
  }

  createMediaStreamSource() {
    return node();
  }

  decodeAudioData(): Promise<FakeBuffer> {
    return Promise.reject(new Error('no decoder in tests'));
  }

  resume() {
    this.state = 'running';
    return Promise.resolve();
  }

  suspend() {
    this.state = 'suspended';
    return Promise.resolve();
  }

  close() {
    this.state = 'closed';
    return Promise.resolve();
  }
}

/** Renders by linear interpolation, so resampling through it is testable. */
export class FakeOfflineAudioContext {
  private src: FakeBuffer | null = null;
  constructor(
    public numberOfChannels: number,
    public length: number,
    public sampleRate: number,
  ) {}
  createBuffer(channels: number, length: number, sampleRate: number) {
    return makeBuffer(channels, length, sampleRate);
  }
  createBufferSource() {
    const self = this;
    return {
      ...node(),
      set buffer(b: FakeBuffer | null) {
        self.src = b;
      },
      get buffer() {
        return self.src;
      },
      start() {},
    };
  }
  get destination() {
    return {};
  }
  startRendering(): Promise<FakeBuffer> {
    const out = makeBuffer(1, this.length, this.sampleRate);
    const src = this.src;
    if (src) {
      const x = src.getChannelData(0);
      const y = out.getChannelData(0);
      const ratio = src.sampleRate / this.sampleRate;
      for (let i = 0; i < y.length; i++) {
        const p = i * ratio;
        const j = Math.floor(p);
        const f = p - j;
        y[i] = j + 1 < x.length ? x[j] * (1 - f) + x[j + 1] * f : (x[j] ?? 0);
      }
    }
    return Promise.resolve(out);
  }
}

const g = globalThis as unknown as Record<string, unknown>;
if (typeof g.AudioContext !== 'function') g.AudioContext = FakeAudioContext;
if (typeof g.OfflineAudioContext !== 'function') g.OfflineAudioContext = FakeOfflineAudioContext;
