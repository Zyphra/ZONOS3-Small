import { ApiError, fromBody, isAbort } from './client';

/**
 * Parsed `data:` payloads of a server-sent event stream. Events split on blank lines (`\n\n` or `\r\n\r\n`), the
 * `data:` lines of one event are joined with `\n`, and the stream ends at `[DONE]`. An event carrying `error`
 * (`{"error":{…}}` or `{"type":"error","error":{…}}`) is thrown as ApiError(200, …); a dropped connection as
 * ApiError(0, 'Network error'). Stopping the iteration early cancels the body.
 */
export async function* sseEvents<T extends object = Record<string, unknown>>(res: Response): AsyncGenerator<T, void, undefined> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let carryCr = false;
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (e) {
        if (isAbort(e)) throw e;
        throw new ApiError(0, 'Network error', { code: 'network' });
      }
      let text = chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      if (carryCr) text = '\r' + text;
      carryCr = !chunk.done && text.endsWith('\r');
      if (carryCr) text = text.slice(0, -1);
      buf += text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
      for (let end = buf.indexOf('\n\n'); end >= 0; end = buf.indexOf('\n\n')) {
        const block = buf.slice(0, end);
        buf = buf.slice(end + 2);
        const ev = parseBlock<T>(block);
        if (ev === 'done') return;
        if (ev) yield ev;
      }
      if (chunk.done) {
        const ev = parseBlock<T>(buf);
        if (ev && ev !== 'done') yield ev;
        return;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

function parseBlock<T>(block: string): T | 'done' | null {
  let data: string | null = null;
  for (const line of block.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const value = line.charCodeAt(5) === 32 ? line.slice(6) : line.slice(5);
    data = data === null ? value : data + '\n' + value;
  }
  if (data === null || data === '') return null;
  if (data === '[DONE]') return 'done';
  const obj = JSON.parse(data) as unknown;
  if (obj && typeof obj === 'object' && 'error' in obj && obj.error) throw fromBody(200, obj);
  return obj as T;
}
