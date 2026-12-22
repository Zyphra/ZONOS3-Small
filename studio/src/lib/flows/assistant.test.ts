import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ContentPart, OnDelta } from '../api/text';
import { Assistant, buildMessages, latencyLine, type AssistantDeps, type LiveLike, type SocketLike, type Turn } from './assistant.svelte';

/** The pipeline only awaits promises (no timers) between steps. */
const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

function fakeSocket() {
  return {
    onAudio: (_pcm: Float32Array) => {},
    onAudioDone: () => {},
    onSessionDone: () => {},
    onError: () => {},
    onClose: () => {},
    isOpen: true,
    fed: [] as string[],
    ended: 0,
    closed: 0,
    feed(text: string) {
      this.fed.push(text);
    },
    end() {
      this.ended++;
    },
    close() {
      this.closed++;
      this.isOpen = false;
    },
  };
}
type FakeSocket = ReturnType<typeof fakeSocket>;

function setup(over: Partial<AssistantDeps> = {}) {
  const sockets: FakeSocket[] = [];
  const live = { id: 7, pushed: 0, stopped: 0, push() {
    this.pushed++;
  }, end() {}, stop() {
    this.stopped++;
  }, setClipId() {} };
  const chat: { signal: AbortSignal | null; emit: OnDelta | null; messages: ChatMessage[] } = { signal: null, emit: null, messages: [] };
  const report = vi.fn();
  const deps: Partial<AssistantDeps> = {
    settings: () => ({
      voice: null,
      style: '',
      maxTokens: 200,
      interrupt: true,
      sensitivity: 0.5,
      redemptionMs: 600,
      textOnly: false,
      mode: 'hands-free',
      saveAudio: false,
    }),
    run: (_kind, _label, fn) => fn(new AbortController().signal),
    chat: (messages, _opts, onDelta, signal) => {
      chat.messages = messages;
      chat.signal = signal;
      chat.emit = onDelta;
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }),
      );
    },
    transcribe: async () => '',
    openSocket: async () => {
      const s = fakeSocket();
      sockets.push(s);
      return s as SocketLike;
    },
    voice: async () => ({ config: {}, params: {}, label: 'Default' }),
    stream: () => live as LiveLike,
    onPlaybackStop: () => () => {},
    clipBase64: async (clipId) => `B64:${clipId}`,
    report,
    now: () => 0,
    ...over,
  };
  return { a: new Assistant(deps), sockets, live, chat, report };
}

const user = (id: string, extra: Partial<Turn> = {}): Turn => ({ id, role: 'user', created: 0, text: '', ...extra });
const reply = (id: string, text: string, extra: Partial<Turn> = {}): Turn => ({ id, role: 'assistant', created: 0, text, ...extra });
const audioParts = (m: ChatMessage) => (Array.isArray(m.content) ? m.content.filter((p: ContentPart) => p.type === 'input_audio') : []);

describe('buildMessages', () => {
  it('sends audio for only the last 4 user turns; older ones as their transcript', () => {
    const turns: Turn[] = [];
    for (let i = 1; i <= 6; i++) {
      turns.push(user(`u${i}`, { spoken: true, heard: `said ${i}` }));
      turns.push(reply(`a${i}`, `answer ${i}`));
    }
    const msgs = buildMessages(turns, (t) => [`wav-${t.id}`]);
    const users = msgs.filter((m) => m.role === 'user');
    expect(users).toHaveLength(6);
    expect(users.slice(0, 2).map((m) => m.content)).toEqual(['said 1', 'said 2']);
    expect(users.slice(2).map((m) => audioParts(m).length)).toEqual([1, 1, 1, 1]);
    expect(audioParts(users[2])[0]).toEqual({ type: 'input_audio', input_audio: { format: 'wav', data: 'wav-u3' } });
    expect(msgs.filter((m) => m.role === 'assistant').map((m) => m.content)).toEqual([1, 2, 3, 4, 5, 6].map((i) => `answer ${i}`));
  });

  it('marks an interrupted reply with " …", keeps typed text beside audio, and omits empty turns', () => {
    const msgs = buildMessages(
      [user('old'), reply('x', ''), user('u', { text: 'And this?', attachments: ['c1'] }), reply('r', 'Short ones: Brew Bay', { interrupted: true })],
      (t) => (t.id === 'u' ? ['wav-c1'] : []),
    );
    expect(msgs).toEqual([
      {
        role: 'user',
        content: [
          { type: 'input_audio', input_audio: { format: 'wav', data: 'wav-c1' } },
          { type: 'text', text: 'And this?' },
        ],
      },
      { role: 'assistant', content: 'Short ones: Brew Bay …' },
    ]);
  });

  it('formats the latency line', () => {
    expect(latencyLine({ firstWordMs: 420, firstVoiceMs: 610 })).toBe('0.42 s to first word · 0.61 s to voice');
  });
});

describe('Assistant', () => {
  it('barge-in mid-stream stops the voice, aborts the chat, closes the socket and keeps the partial text', async () => {
    vi.useFakeTimers();
    const { a, sockets, live, chat, report } = setup();
    a.sendText('Name a coffee shop');
    await flush();
    expect(a.state).toBe('thinking');
    chat.emit!('Short ones: ', 'Short ones: ');
    chat.emit!('Brew Bay', 'Short ones: Brew Bay');
    expect(sockets).toHaveLength(1);
    expect(sockets[0].fed.join('')).toBe('Short ones: Brew Bay');
    sockets[0].onAudio(new Float32Array(441));
    expect(a.state).toBe('speaking');
    expect(live.pushed).toBe(1);

    a.onVadRealStart();
    expect(a.state).toBe('interrupted');
    expect(chat.signal!.aborted).toBe(true);
    expect(sockets[0].closed).toBeGreaterThan(0);
    expect(live.stopped).toBe(1);
    const last = a.turns.at(-1)!;
    expect(last).toMatchObject({ role: 'assistant', text: 'Short ones: Brew Bay', interrupted: true });

    // Late audio from the closed socket is ignored; the abort is not an error.
    sockets[0].onAudio(new Float32Array(441));
    await flush();
    expect(live.pushed).toBe(1);
    expect(report).not.toHaveBeenCalled();

    vi.advanceTimersByTime(600);
    expect(a.state).toBe('hearing');
    a.destroy();
    vi.useRealTimers();
  });

  it('sends the audio of the last 4 user turns of a conversation', async () => {
    const { a, chat } = setup();
    const turns: Turn[] = [];
    for (let i = 1; i <= 5; i++) {
      turns.push(user(`u${i}`, { spoken: true, heard: `said ${i}`, clipId: `c${i}` }));
      turns.push(reply(`a${i}`, `answer ${i}`));
    }
    a.load(turns);
    a.sendText('And now?');
    await flush();
    const users = chat.messages.filter((m) => m.role === 'user');
    expect(users.map((m) => audioParts(m).map((p) => (p.type === 'input_audio' ? p.input_audio.data : '')))).toEqual([
      [],
      [],
      ['B64:c3'],
      ['B64:c4'],
      ['B64:c5'],
      [],
    ]);
    expect(users[0].content).toBe('said 1');
    expect(users[5].content).toEqual([{ type: 'text', text: 'And now?' }]);
    a.destroy();
  });

  it('reopens a socket that closed before the first delta', async () => {
    const { a, sockets, chat } = setup();
    a.sendText('Hello?');
    await flush();
    expect(sockets).toHaveLength(1);
    sockets[0].isOpen = false;
    sockets[0].onClose();
    chat.emit!('Hi', 'Hi');
    await flush();
    expect(sockets).toHaveLength(2);
    expect(sockets[1].fed).toEqual(['Hi']);
    a.destroy();
  });
});
