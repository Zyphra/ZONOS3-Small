/**
 * The flows end to end against the fake inference server (test/fake-upstream.mjs, spawned on a free port):
 * real requests, SSE parsing, notes and clips written to the (fake) IndexedDB.
 */
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { wavBlob } from '../audio/wav';
import { BUILTIN_RECIPES, runRecipe } from '../recipes';
import { createClip, getClipMeta } from '../store/clips.svelte';
import { askClip, describeClip, matchDelivery, transcribeClip, translateClip } from './notes';
import { continueClip, readAloud, speakText } from './speak';

interface Child {
  stdout: { on(event: 'data', listener: (chunk: Uint8Array) => void): void };
  kill(): void;
}
interface NodeProcess {
  execPath: string;
  cwd(): string;
  getBuiltinModule(id: 'node:child_process'): { spawn(cmd: string, args: string[], opts: { stdio: string[] }): Child };
}
// Node's own process: the studio tsconfig has no Node types (they would change the app's timer types).
const node = Reflect.get(globalThis, 'process') as NodeProcess;

let proc: Child | undefined;
let base = '';

interface Recorded {
  route: string;
  body: Record<string, unknown>;
}

beforeAll(async () => {
  // Vitest runs from the studio root (import.meta.url is not a file URL under happy-dom).
  const script = `${node.cwd()}/test/fake-upstream.mjs`;
  proc = node.getBuiltinModule('node:child_process').spawn(node.execPath, [script, '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const { promise, resolve } = Promise.withResolvers<string>();
  const decoder = new TextDecoder();
  let out = '';
  proc.stdout.on('data', (chunk) => {
    out += decoder.decode(chunk, { stream: true });
    const m = /^listening (\d+)/m.exec(out);
    if (m) resolve(m[1]);
  });
  base = `http://127.0.0.1:${await promise}`;
  // Same origin as the fake server: the client's relative `/v1/…` paths resolve to it, and CORS stays out of the way.
  const dom = Reflect.get(window, 'happyDOM') as { setURL(url: string): void };
  dom.setURL(`${base}/`);
  // happy-dom's fetch throws an uncaught "Controller is already closed" when a streamed body is cancelled after it
  // ended (sseEvents always cancels); reading each body whole first keeps the run clean. SSE parsing is unchanged.
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await realFetch(input, init);
    return new Response(await res.arrayBuffer(), { status: res.status, statusText: res.statusText, headers: res.headers });
  });
}, 20_000);

afterAll(() => {
  vi.unstubAllGlobals();
  proc?.kill();
});

async function requests(route: string): Promise<Recorded[]> {
  const all = (await (await fetch(`${base}/__fake/requests`)).json()) as Recorded[];
  return all.filter((r) => r.route === route);
}

async function upload() {
  const pcm = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i / 7) * 0.2);
  return createClip({ kind: 'upload', name: 'Team sync', blob: wavBlob(pcm, 16000), pcm, sr: 16000, provenance: { route: 'upload', params: {} } });
}

describe('flows against the fake upstream', () => {
  test('notes: transcribe (streamed), translate, describe, ask, match delivery', async () => {
    const c = await upload();
    const deltas: string[] = [];
    const t = await transcribeClip(c.id, { speakerLabels: true, pauses: false }, (_d, text) => deltas.push(text));
    expect(t.text).toBe('[speaker:1]Hello there, how are you? [speaker:2]I am fine, thank you.');
    expect(deltas.length).toBeGreaterThan(1);
    expect((await translateClip(c.id, 'French')).text).toMatch(/^\(French\) /);
    expect((await describeClip(c.id)).text).toBe('Rain falling on a tin roof.');
    expect((await askClip(c.id, 'What language is spoken?', () => {})).text).toBe('You said: What language is spoken?');
    expect(await matchDelivery(c.id)).toMatch(/^You said: Describe the speaker/);
    expect(getClipMeta(c.id)!.notes.map((n) => n.kind)).toEqual(['transcript', 'translation', 'caption', 'answer', 'answer']);
    const [tr] = await requests('/v1/audio/transcriptions');
    expect(tr.body).toMatchObject({ speaker_labels: 'true', pauses: 'false', stream: 'true' });
    const chats = await requests('/v1/chat/completions');
    expect(chats[0].body).toMatchObject({ task: 'caption', max_tokens: 120, temperature: 0 });
    expect(chats[2].body).toMatchObject({ max_tokens: 80, temperature: 0 });
  }, 30_000);

  test('clips: speak, read aloud in chunks, continue, translate in the original voice', async () => {
    const c = await upload();
    let chunks = 0;
    const s = await speakText('Hello there, how are you?', { voiceRefs: [{ kind: 'clip', clipId: c.id }], variation: 'steady', seed: 7 }, () => chunks++);
    expect(s.kind).toBe('speech');
    expect(s.duration).toBeGreaterThan(0.5);
    expect(chunks).toBeGreaterThan(0);
    expect(s.provenance.params).toMatchObject({ input: 'Hello there, how are you?', seed: 7, temperature: 0.6, top_p: 0.6, ref_audio: { clipId: c.id } });

    const long = Array.from({ length: 2 }, () => 'A sentence that repeats. '.repeat(120).trim()).join('\n\n');
    const read = await readAloud(long, { voiceRefs: [{ kind: 'default' }], variation: 'balanced' });
    expect(read.provenance.params.chunks).toBe(2);

    const cont = await continueClip(c.id, 2, { variation: 'balanced', seed: 3 });
    expect(cont.kind).toBe('continuation');
    expect(cont.duration).toBeCloseTo(2, 1);
    expect(cont.sources).toEqual([c.id]);

    const out = await runRecipe(BUILTIN_RECIPES[0], c.id, { language: 'French' });
    const last = out[out.length - 1];
    expect(last.kind).toBe('clip');
    if (last.kind === 'clip') expect(getClipMeta(last.clipId)!.name).toBe('Team sync · French');
    const speech = await requests('/v1/audio/speech');
    const translated = speech[speech.length - 1].body;
    expect(String(translated.input)).toMatch(/^\(French\) /);
    expect(String(translated.ref_audio)).toMatch(/^data:audio\/wav;base64,/);
    expect(speech.some((r) => r.body.response_format === 'pcm' && r.body.stream_format === 'sse')).toBe(true);
  }, 60_000);
});
