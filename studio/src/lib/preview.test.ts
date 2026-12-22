import { afterEach, expect, test, vi } from 'vitest';
import { previewVoice } from './preview';
import { mergeVoices } from './voices.svelte';

const sse = (...events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('the second preview of a voice replays the cached audio without a request', async () => {
  const pcm = btoa(String.fromCharCode(0, 64, 0, 192));
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(sse({ type: 'speech.audio.delta', audio: pcm }, { type: 'speech.audio.done', finish_reason: 'stop' }), {
        headers: { 'content-type': 'text/event-stream' },
      }),
  );
  vi.stubGlobal('fetch', fetch);
  const [kenji] = mergeVoices([{ name: 'kenji', created_at: 1, duration_s: 20, ref_text: 'こんにちは。元気ですか。' }], {});

  await previewVoice(kenji);
  await previewVoice(kenji);

  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0];
  expect(url).toContain('/v1/audio/speech');
  expect(JSON.parse(String(init.body))).toMatchObject({ input: 'こんにちは。', voice: 'kenji' });
});
