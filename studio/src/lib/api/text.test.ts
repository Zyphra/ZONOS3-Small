import { afterEach, describe, expect, it, vi } from 'vitest';
import { chat, complete, transcribe, translate } from './text';

const sse = (...events: (object | string)[]) =>
  events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');

function mockFetch(body: string) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(body));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const wav = () => new Blob([new Uint8Array(8)], { type: 'audio/wav' });

afterEach(() => vi.unstubAllGlobals());

describe('transcribe', () => {
  it('streams deltas and returns the done text and usage', async () => {
    const fetch = mockFetch(
      sse(
        { type: 'transcript.text.delta', delta: '[speaker:1]Good' },
        { type: 'transcript.text.delta', delta: ' evening.' },
        { type: 'transcript.text.done', text: '[speaker:1]Good evening.', usage: { type: 'tokens', input_tokens: 3, output_tokens: 4, total_tokens: 7 } },
      ),
    );
    const seen: string[] = [];
    const res = await transcribe(wav(), { speakerLabels: true, prompt: 'Before' }, (_, text) => seen.push(text));
    expect(seen).toEqual(['[speaker:1]Good', '[speaker:1]Good evening.']);
    expect(res).toEqual({ text: '[speaker:1]Good evening.', usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 } });
    const form = fetch.mock.calls[0][1].body as FormData;
    expect(form.get('speaker_labels')).toBe('true');
    expect(form.get('pauses')).toBe('false');
    expect(form.get('prompt')).toBe('Before');
    expect(form.get('stream')).toBe('true');
    expect(form.has('instructions')).toBe(false);
  });

  it('reads the json body when not streaming', async () => {
    const fetch = mockFetch(JSON.stringify({ text: 'Hello.' }));
    expect(await transcribe(wav(), { pauses: true })).toEqual({ text: 'Hello.', usage: undefined });
    const form = fetch.mock.calls[0][1].body as FormData;
    expect([form.get('pauses'), form.get('speaker_labels'), form.get('stream')]).toEqual(['true', 'false', 'false']);
  });
});

describe('translate', () => {
  it('sends the language', async () => {
    const fetch = mockFetch(JSON.stringify({ text: 'Bonjour.' }));
    expect((await translate(wav(), 'French')).text).toBe('Bonjour.');
    expect((fetch.mock.calls[0][1].body as FormData).get('language')).toBe('French');
  });
});

describe('chat', () => {
  it('joins streamed content and takes the finish reason and usage from their chunks', async () => {
    const fetch = mockFetch(
      sse(
        { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: 'Adult' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: ' male.' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
        '[DONE]',
      ),
    );
    const deltas: string[] = [];
    const res = await chat(
      [{ role: 'user', content: [{ type: 'input_audio', input_audio: { format: 'wav', data: 'AAAA' } }, { type: 'text', text: 'Who?' }] }],
      { maxTokens: 80, sampling: { temperature: 0 } },
      (d) => deltas.push(d),
    );
    expect(deltas).toEqual(['Adult', ' male.']);
    expect(res).toEqual({ text: 'Adult male.', finishReason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } });
    const body = JSON.parse(fetch.mock.calls[0][1].body as string);
    expect(body).toMatchObject({ max_tokens: 80, temperature: 0, stream: true });
    expect(body.task).toBeUndefined();
  });

  it('reads message content when not streaming', async () => {
    mockFetch(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'Rain.' }, finish_reason: 'stop' }] }));
    expect(await chat([{ role: 'user', content: 'x' }], { task: 'caption' })).toMatchObject({ text: 'Rain.', finishReason: 'stop' });
  });
});

describe('complete', () => {
  it('joins streamed text', async () => {
    mockFetch(
      sse(
        { choices: [{ index: 0, text: ' Hello', finish_reason: null }] },
        { choices: [{ index: 0, text: ' there.', finish_reason: 'length' }] },
        '[DONE]',
      ),
    );
    expect(await complete('Maya:', { maxTokens: 20 }, () => {})).toMatchObject({ text: ' Hello there.', finishReason: 'length' });
  });
});
