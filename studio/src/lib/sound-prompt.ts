/**
 * Text-to-sound prompts state the clip's length, as the training prompts do: every generation prompt the model was
 * trained on gives the duration of its clip in the text ("Duration: roughly 5 s", "a 3-second clip", "lasting 7
 * seconds"), over clips of at most 30 s. Measured on zonos3-small: with "Duration: N s." on its own line the clip ends
 * within about half a second of N for N up to 30; without it the model runs on until max_seconds; asked for more than
 * 30 s it stops early, after 5–30 s. So lengths up to 30 s are stated in the prompt, with max_seconds left as headroom
 * for the model to end on its own, and longer ones are sent as before: no stated length, cut at max_seconds.
 */

/** The longest length the model was trained to read from a prompt. */
export const MAX_STATED_SECONDS = 30;

const DURATION_LINE = /\nDuration: (\d+(?:\.\d+)?) s\.$/;

/** The prompt and max_seconds of a `/v1/audio/generations` request for a clip of `seconds`. */
export function soundRequest(prompt: string, seconds: number): { prompt: string; max_seconds: number } {
  const text = prompt.trim();
  if (seconds > MAX_STATED_SECONDS) return { prompt: text, max_seconds: seconds };
  return { prompt: `${text}\nDuration: ${Number(seconds.toFixed(1))} s.`, max_seconds: Math.ceil(seconds * 1.25) + 2 };
}

/** Reverses `soundRequest`: the prompt as written and the length asked for. */
export function parseSoundRequest(prompt: string, maxSeconds?: number): { prompt: string; seconds?: number } {
  const m = DURATION_LINE.exec(prompt);
  return m ? { prompt: prompt.slice(0, m.index), seconds: Number(m[1]) } : { prompt, seconds: maxSeconds };
}
