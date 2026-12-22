import { getContext } from './context';
import { closeMic, openMic } from './mic';

export interface LevelMeter {
  /** Stop sampling and release the audio graph. */
  stop(): void;
}

const FPS = 10;

/**
 * A live input level for a microphone stream on the shared context: an AnalyserNode sampled at ~10 fps, reported as
 * RMS in 0…1 (scaled so normal speech fills most of a bar).
 */
export function levelMeter(stream: MediaStream, onLevel: (rms: number) => void): LevelMeter {
  const ctx = getContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  const source = ctx.createMediaStreamSource(stream);
  source.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  let last = 0;
  let raf = 0;
  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    if (now - last < 1000 / FPS) return;
    last = now;
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    // Speech sits around −20 dBFS RMS (0.1): ×4 puts it near the top of the bar without clipping quiet rooms to zero.
    onLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4));
  };
  raf = requestAnimationFrame(tick);
  return {
    stop() {
      cancelAnimationFrame(raf);
      source.disconnect();
      analyser.disconnect();
      onLevel(0);
    },
  };
}

const PREFERRED = 'audio/webm;codecs=opus';

/** MediaRecorder capture (webm/opus where supported, else the browser's default type) with a live level. */
export class Recorder {
  level = $state(0);
  recording = $state(false);
  /** Seconds since start, updated with the level. */
  elapsed = $state(0);

  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private meter: LevelMeter | null = null;
  private stream: MediaStream | null = null;
  private ownsStream = false;
  private startedAt = 0;

  /** Starts recording `stream`, or a freshly opened mic (closed again on stop). Throws MicError. */
  async start(stream?: MediaStream): Promise<void> {
    if (this.recording) return;
    this.ownsStream = !stream;
    this.stream = stream ?? (await openMic());
    const mimeType = MediaRecorder.isTypeSupported(PREFERRED) ? PREFERRED : undefined;
    this.rec = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.startedAt = performance.now();
    this.elapsed = 0;
    this.meter = levelMeter(this.stream, (l) => {
      this.level = l;
      if (this.recording) this.elapsed = (performance.now() - this.startedAt) / 1000;
    });
    this.rec.start(250);
    this.recording = true;
  }

  /** Ends the recording and resolves to its audio. */
  stop(): Promise<Blob> {
    const rec = this.rec;
    if (!rec) return Promise.reject(new Error('Not recording'));
    const { promise, resolve } = Promise.withResolvers<Blob>();
    const finish = () => resolve(new Blob(this.chunks, { type: rec.mimeType || this.chunks[0]?.type || 'audio/webm' }));
    if (rec.state === 'inactive') finish();
    else {
      rec.onstop = finish;
      rec.stop();
    }
    this.release();
    return promise;
  }

  /** Ends the recording and drops it. */
  cancel(): void {
    if (this.rec && this.rec.state !== 'inactive') {
      this.rec.onstop = null;
      this.rec.stop();
    }
    this.release();
  }

  private release() {
    this.meter?.stop();
    this.meter = null;
    if (this.ownsStream && this.stream) closeMic(this.stream);
    this.stream = null;
    this.rec = null;
    this.recording = false;
  }
}
