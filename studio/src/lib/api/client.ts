/**
 * HTTP helpers over the studio server's same-origin proxy. Every helper resolves to the Response when it is ok and
 * throws ApiError otherwise (the OpenAI error shape `{"error":{message,type,param,code}}`, else the body text).
 * A network failure becomes ApiError(0, 'Network error', code 'network'); an abort rethrows the DOMException.
 */

export class ApiError extends Error {
  status: number;
  code: string | null;
  param: string | null;
  type: string;

  constructor(status: number, message: string, opts: { code?: string | null; param?: string | null; type?: string } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = opts.code ?? null;
    this.param = opts.param ?? null;
    this.type = opts.type ?? (status >= 500 ? 'server_error' : 'invalid_request_error');
  }
}

/** Builds an ApiError from a status and a parsed or raw body. */
export function fromBody(status: number, body: unknown): ApiError {
  if (typeof body === 'string') {
    try {
      return fromBody(status, JSON.parse(body));
    } catch {
      return new ApiError(status, body.trim() || `HTTP ${status}`);
    }
  }
  const err = (body as { error?: { message?: unknown; type?: unknown; param?: unknown; code?: unknown } } | null)?.error;
  if (err && typeof err === 'object') {
    return new ApiError(status, typeof err.message === 'string' && err.message ? err.message : `HTTP ${status}`, {
      code: typeof err.code === 'string' ? err.code : null,
      param: typeof err.param === 'string' ? err.param : null,
      type: typeof err.type === 'string' ? err.type : undefined,
    });
  }
  return new ApiError(status, `HTTP ${status}`);
}

async function send(path: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'Network error', { code: 'network' });
  }
  if (!res.ok) throw fromBody(res.status, await res.text().catch(() => ''));
  return res;
}

export function postJson(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return send(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
}

export function postForm(path: string, form: FormData, signal?: AbortSignal): Promise<Response> {
  return send(path, { method: 'POST', body: form, signal });
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await send(path, { method: 'GET', signal });
  return (await res.json()) as T;
}

export function del(path: string, signal?: AbortSignal): Promise<Response> {
  return send(path, { method: 'DELETE', signal });
}

export const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';
