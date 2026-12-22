import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './client';
import { continueAudio, streamAudio } from './audio';

const sse = (...events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

function samples(...v: number[]) {
  const b = new Uint8Array(v.length * 2);
  const dv = new DataView(b.buffer);
  v.forEach((x, i) => dv.setInt16(i * 2, x, true));
  return b;
}

function mockFetch(body: string) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(body, { headers: { 'content-type': 'text/event-stream' } }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('streamAudio', () => {
  it('concatenates PCM deltas, times the first delta, and reports the finish reason', async () => {
    const bytes = samples(16384, -16384, 8192, 4096);
    const fetch = mockFetch(
      sse(
        { type: 'speech.audio.delta', audio: b64(bytes.subarray(0, 3)) },
        { type: 'speech.audio.delta', audio: b64(bytes.subarray(3)) },
        { type: 'speech.audio.done', usage: { input_tokens: 5, output_tokens: 9, total_tokens: 14 }, finish_reason: 'length' },
      ),
    );
    vi.spyOn(performance, 'now').mockReturnValueOnce(1000).mockReturnValueOnce(1132).mockReturnValueOnce(1500);
    const chunks: number[] = [];
    const res = await streamAudio('/v1/audio/speech', { input: 'Hi.', response_format: 'wav', seed: 3 }, (pcm) => chunks.push(pcm.length));

    expect(Array.from(res.pcm)).toEqual([0.5, -0.5, 0.25, 0.125]);
    expect(chunks).toEqual([1, 3]);
    expect(res).toMatchObject({
      sampleRate: 44100,
      finishReason: 'length',
      usage: { input_tokens: 5, output_tokens: 9, total_tokens: 14 },
      ttfaMs: 132,
      totalMs: 500,
    });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/v1/audio/speech');
    expect(JSON.parse(init.body as string)).toEqual({
      input: 'Hi.',
      seed: 3,
      response_format: 'pcm',
      sample_rate: 44100,
      stream: true,
      stream_format: 'sse',
    });
  });

  it('grows past its initial capacity without losing samples', async () => {
    const n = 30000;
    const big = samples(...Array.from({ length: n }, (_, i) => (i % 100) * 100));
    mockFetch(
      sse(
        { type: 'speech.audio.delta', audio: b64(big) },
        { type: 'speech.audio.delta', audio: b64(big) },
        { type: 'speech.audio.done', finish_reason: 'stop' },
      ),
    );
    const res = await streamAudio('/v1/audio/generations', { prompt: 'rain' });
    expect(res.pcm.length).toBe(2 * n);
    expect(Math.round(res.pcm[n + 99] * 32768)).toBe(9900);
  });

  it('fails when the stream ends without speech.audio.done', async () => {
    mockFetch(sse({ type: 'speech.audio.delta', audio: b64(samples(1, 2)) }));
    await expect(streamAudio('/v1/audio/speech', { input: 'x' })).rejects.toBeInstanceOf(ApiError);
  });
});

describe('continueAudio', () => {
  it('sends the clip and fields as multipart with the streaming fields forced', async () => {
    const fetch = mockFetch(sse({ type: 'speech.audio.done', finish_reason: 'stop' }));
    const res = await continueAudio(new Blob([new Uint8Array(4)], { type: 'audio/wav' }), { max_seconds: 8, seed: 7, temperature: 0.6 });
    expect(res.ttfaMs).toBeNull();
    const form = fetch.mock.calls[0][1].body as FormData;
    expect(form.get('file')).toBeInstanceOf(Blob);
    expect(Object.fromEntries([...form.entries()].filter(([k]) => k !== 'file'))).toEqual({
      max_seconds: '8',
      seed: '7',
      temperature: '0.6',
      response_format: 'pcm',
      sample_rate: '44100',
      stream: 'true',
      stream_format: 'sse',
    });
  });
});
