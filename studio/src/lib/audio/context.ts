/**
 * The studio's one AudioContext, created on first use, and its output bus: everything audible connects to `master`,
 * which feeds `analyser` (the Converse Orb reads output level there) and then the speakers.
 */

interface Bus {
  ctx: AudioContext;
  master: GainNode;
  analyser: AnalyserNode;
}

let bus: Bus | null = null;

function getBus(): Bus {
  if (!bus) {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    const master = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    master.connect(analyser);
    analyser.connect(ctx.destination);
    bus = { ctx, master, analyser };
  }
  return bus;
}

export const getContext = (): AudioContext => getBus().ctx;
export const getMaster = (): GainNode => getBus().master;
export const getAnalyser = (): AnalyserNode => getBus().analyser;

/** The context, resumed if the browser suspended it (call from a user gesture where possible). */
export async function runningContext(): Promise<AudioContext> {
  const ctx = getContext();
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}

/** Resumes the context on the next pointer or key press, so later playback isn't blocked by autoplay rules. */
export function resumeOnGesture(): void {
  const events = ['pointerdown', 'keydown', 'touchend'] as const;
  const onGesture = () => {
    void runningContext().then((ctx) => {
      if (ctx.state === 'running') for (const e of events) window.removeEventListener(e, onGesture, true);
    });
  };
  for (const e of events) window.addEventListener(e, onGesture, true);
}
