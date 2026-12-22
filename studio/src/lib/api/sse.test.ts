import { describe, expect, it } from 'vitest';
import { ApiError } from './client';
import { sseEvents } from './sse';

function chunkedResponse(chunks: string[]): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const s of chunks) c.enqueue(enc.encode(s));
        c.close();
      },
    }),
  );
}

async function collect(res: Response) {
  const out: unknown[] = [];
  for await (const ev of sseEvents(res)) out.push(ev);
  return out;
}

describe('sseEvents', () => {
  it('reassembles events split across chunk boundaries, CRLF included', async () => {
    const res = chunkedResponse(['da', 'ta: {"a":', '1}\r', '\n\r\ndata:{"b":"x"}\n', '\ndata: {"c":', '\ndata: 3}\n\n']);
    expect(await collect(res)).toEqual([{ a: 1 }, { b: 'x' }, { c: 3 }]);
  });

  it('decodes multi-byte characters split across chunks', async () => {
    const bytes = new TextEncoder().encode('data: {"t":"é"}\n\n');
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes.slice(0, 12));
          c.enqueue(bytes.slice(12));
          c.close();
        },
      }),
    );
    expect(await collect(res)).toEqual([{ t: 'é' }]);
  });

  it('stops at [DONE] and ignores what follows', async () => {
    const res = chunkedResponse(['data: {"n":1}\n\ndata: [DONE]\n\ndata: {"n":2}\n\n']);
    expect(await collect(res)).toEqual([{ n: 1 }]);
  });

  it('yields a final event without a trailing blank line', async () => {
    expect(await collect(chunkedResponse(['data: {"n":1}']))).toEqual([{ n: 1 }]);
  });

  it.each([
    ['bare', { error: { message: 'boom', type: 'server_error', param: null, code: 'engine' } }],
    ['typed', { type: 'error', error: { message: 'boom', type: 'server_error', param: null, code: 'engine' } }],
  ])('throws ApiError(200) on a %s error event', async (_, payload) => {
    const res = chunkedResponse([`data: {"ok":true}\n\ndata: ${JSON.stringify(payload)}\n\n`]);
    const seen: unknown[] = [];
    const err = await (async () => {
      for await (const ev of sseEvents(res)) seen.push(ev);
    })().catch((e: unknown) => e);
    expect(seen).toEqual([{ ok: true }]);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 200, message: 'boom', code: 'engine' });
  });
});
