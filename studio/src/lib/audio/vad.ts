import type { FrameProcessorOptions, RealTimeVADOptions } from '@ricky0123/vad-web';
import { getContext } from './context';

export type VadCallbacks = Partial<
  Pick<RealTimeVADOptions, 'onSpeechStart' | 'onSpeechRealStart' | 'onSpeechEnd' | 'onVADMisfire' | 'onFrameProcessed'>
>;

export interface VadOptions {
  positiveSpeechThreshold: number;
  negativeSpeechThreshold: number;
  redemptionMs: number;
}

export interface Vad {
  start(): Promise<void>;
  pause(): Promise<void>;
  destroy(): Promise<void>;
  setOptions(update: Partial<FrameProcessorOptions>): void;
}

/**
 * Silero VAD (v5) on an already open mic stream, on the shared context. The library and onnxruntime load on first
 * use; their assets are served under /vad/. The VAD starts paused: call `start()`.
 */
export async function createVad(stream: MediaStream, callbacks: VadCallbacks, opts: VadOptions): Promise<Vad> {
  const [{ MicVAD }, ort] = await Promise.all([import('@ricky0123/vad-web'), import('onnxruntime-web/wasm')]);
  ort.env.wasm.numThreads = 1;
  const defined = Object.fromEntries(Object.entries(callbacks).filter(([, fn]) => fn !== undefined)) as VadCallbacks;
  const vad = await MicVAD.new({
    audioContext: getContext(),
    getStream: async () => stream,
    pauseStream: async () => {},
    resumeStream: async () => stream,
    baseAssetPath: '/vad/',
    onnxWASMBasePath: '/vad/',
    model: 'v5',
    ortConfig: (o) => {
      o.env.wasm.numThreads = 1;
    },
    positiveSpeechThreshold: opts.positiveSpeechThreshold,
    negativeSpeechThreshold: opts.negativeSpeechThreshold,
    redemptionMs: opts.redemptionMs,
    preSpeechPadMs: 300,
    minSpeechMs: 250,
    submitUserSpeechOnPause: false,
    startOnLoad: false,
    ...defined,
  });
  return {
    start: () => vad.start(),
    pause: () => vad.pause(),
    destroy: () => vad.destroy(),
    setOptions: (update) => vad.setOptions(update),
  };
}
