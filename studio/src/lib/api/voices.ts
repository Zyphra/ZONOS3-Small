import { del, getJson, postForm } from './client';

/** A voice registered on the server (`uploaded_voices` of GET /v1/audio/voices). */
export interface ServerVoice {
  name: string;
  /** Unix seconds. */
  created_at: number;
  duration_s: number;
  ref_text: string | null;
}

/** `voices` lists every usable name including "default"; `uploaded` details the registered ones. */
export async function listVoices(signal?: AbortSignal): Promise<{ voices: string[]; uploaded: ServerVoice[] }> {
  const body = await getJson<{ voices?: string[]; uploaded_voices?: ServerVoice[] }>('/v1/audio/voices', signal);
  return { voices: body.voices ?? [], uploaded: body.uploaded_voices ?? [] };
}

/** Registers a voice (the caller has confirmed consent). A taken name throws ApiError 409. */
export async function createVoice(
  name: string,
  sample: Blob,
  refText: string,
  signal?: AbortSignal,
): Promise<Omit<ServerVoice, 'ref_text'>> {
  const form = new FormData();
  form.set('name', name);
  form.set('consent', 'yes');
  form.set('audio_sample', sample, 'sample.wav');
  if (refText.trim()) form.set('ref_text', refText.trim());
  const res = await postForm('/v1/audio/voices', form, signal);
  return (await res.json()) as Omit<ServerVoice, 'ref_text'>;
}

export async function deleteVoice(name: string): Promise<void> {
  await del(`/v1/audio/voices/${encodeURIComponent(name)}`);
}
