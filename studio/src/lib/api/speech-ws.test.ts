import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './client';
import { SpeechSocket } from './speech-ws';

class FakeWs {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static last: FakeWs;
  readyState = FakeWs.CONNECTING;
  binaryType = 'blob';
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    FakeWs.last = this;
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = FakeWs.CLOSED;
    this.onclose?.();
  }
  // server side
  accept() {
    this.readyState = FakeWs.OPEN;
    this.onopen?.();
  }
  json(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  binary(bytes: number[]) {
    this.onmessage?.({ data: new Uint8Array(bytes).buffer });
  }
}

beforeEach(() => vi.stubGlobal('WebSocket', FakeWs));
afterEach(() => vi.unstubAllGlobals());

describe('SpeechSocket', () => {
  it('configures, feeds text, decodes binary frames, and reports utterance and session ends', async () => {
    const opening = SpeechSocket.open({ voice: 'harper', instructions: 'Calm.' });
    const ws = FakeWs.last;
    expect(ws.url).toMatch(/^ws:\/\/.+\/v1\/audio\/speech\/stream$/);
    ws.accept();
    expect(ws.sent[0]).toEqual({ type: 'session.config', voice: 'harper', instructions: 'Calm.', response_format: 'pcm', sample_rate: 44100 });
    ws.json({ type: 'session.configured', session_id: 's', response_format: 'pcm', sample_rate: 44100 });
    const sock = await opening;
    expect(ws.binaryType).toBe('arraybuffer');

    const audio: number[] = [];
    const done = vi.fn();
    const sessionDone = vi.fn();
    sock.onAudio = (pcm) => audio.push(...Array.from(pcm, (x) => x * 32768));
    sock.onAudioDone = done;
    sock.onSessionDone = sessionDone;

    sock.feed('Hello ');
    sock.feed('');
    sock.end();
    expect(ws.sent.slice(1)).toEqual([{ type: 'input.text', text: 'Hello ' }, { type: 'input.done' }]);

    ws.json({ type: 'audio.start', utterance_index: 0, format: 'pcm', sample_rate: 44100 });
    ws.binary([0x00, 0x40, 0x00]);
    ws.binary([0xc0]);
    ws.json({ type: 'audio.done', utterance_index: 0, usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 }, finish_reason: 'stop' });
    ws.json({ type: 'session.done', utterance_index: 0 });
    expect(audio).toEqual([16384, -16384]);
    expect(done).toHaveBeenCalledWith({ finishReason: 'stop', usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 }, utteranceIndex: 0 });
    expect(sessionDone).toHaveBeenCalledOnce();

    const closed = vi.fn();
    sock.onClose = closed;
    sock.close();
    expect(ws.sent.at(-1)).toEqual({ type: 'session.close' });
    expect(closed).toHaveBeenCalledOnce();
    expect(sock.isOpen).toBe(false);
  });

  it('rejects with the server error when configuration fails', async () => {
    const opening = SpeechSocket.open({ voice: 'nobody' });
    const ws = FakeWs.last;
    ws.accept();
    ws.json({ type: 'error', error: { message: "voice 'nobody' is not registered", type: 'invalid_request_error', param: 'voice', code: null } });
    const err = await opening.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ message: "voice 'nobody' is not registered", param: 'voice' });
  });

  it('rejects with AbortError when aborted while opening', async () => {
    const ctl = new AbortController();
    const opening = SpeechSocket.open({}, { signal: ctl.signal });
    ctl.abort();
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeWs.last.readyState).toBe(FakeWs.CLOSED);
  });
});
