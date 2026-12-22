/**
 * Voice Preview: speaks the first sentence of a voice's reference transcript in that voice, streamed to the
 * transport. The audio is kept in memory per voice for the session, so a second preview replays it with no request.
 */
import { streamAudio } from './api/audio';
import { streamStart } from './audio/transport.svelte';
import { runJob } from './jobs.svelte';
import { previewText, type VoiceEntry } from './voices.svelte';

const cache = new Map<string, Float32Array>();
const pending = new Map<string, Promise<Float32Array>>();

/** The transport label of a voice's preview (lets a button tell that its preview is the one playing). */
export function previewLabel(entry: VoiceEntry): string {
  return `Preview · ${entry.display}`;
}

/** Plays a voice's preview: from the session cache, else streamed from the server (and then cached). */
export async function previewVoice(entry: VoiceEntry): Promise<void> {
  const label = previewLabel(entry);
  const live = streamStart(label);
  const hit = cache.get(entry.name);
  if (hit) {
    live.push(hit);
    live.end();
    return;
  }
  const inflight = pending.get(entry.name);
  if (inflight) {
    // A preview of this voice is already streaming: replay it once it is complete.
    const pcm = await inflight;
    live.push(pcm);
    live.end();
    return;
  }
  const job = runJob('speech', label, (signal) =>
    streamAudio('/v1/audio/speech', { input: previewText(entry), voice: entry.name }, (pcm) => live.push(pcm), signal),
  ).then((r) => r.pcm);
  pending.set(entry.name, job);
  try {
    const pcm = await job;
    cache.set(entry.name, pcm);
    live.end();
  } catch (err) {
    live.stop();
    throw err;
  } finally {
    pending.delete(entry.name);
  }
}
