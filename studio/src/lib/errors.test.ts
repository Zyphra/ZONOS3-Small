import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api/client';
import { server } from './api/health.svelte';
import { errorMessage, reportError } from './errors';
import { dismiss, toasts } from './toasts.svelte';

afterEach(() => {
  for (const t of [...toasts.list]) dismiss(t.id);
  server.upstream = null;
});

describe('errorMessage', () => {
  it.each([
    [new ApiError(429, 'queue full'), 'Server busy: its queue is full. Try again in a moment.'],
    [new ApiError(401, 'invalid key'), 'The inference server needs an API key: start the studio server with --api-key-file.'],
    [new ApiError(504, 'x', { code: 'upstream_timeout' }), 'The inference server did not answer in time.'],
    [new ApiError(413, 'x'), 'Too large for one request (25 MB limit).'],
    [new ApiError(400, "voice 'x' is not registered"), "voice 'x' is not registered"],
    [new ApiError(500, 'Traceback…'), 'The server hit an internal error.'],
  ])('maps %o', (err, message) => {
    expect(errorMessage(err)).toBe(message);
  });

  it('names the upstream when it cannot be reached', () => {
    server.upstream = 'http://dgxh100-042:8000';
    expect(errorMessage(new ApiError(502, 'upstream unreachable: ECONNREFUSED', { code: 'upstream_unreachable' }))).toBe(
      "Can't reach the inference server at http://dgxh100-042:8000.",
    );
  });
});

describe('reportError', () => {
  it('offers Retry on 429 when given a retry callback', () => {
    const retry = vi.fn();
    reportError(new ApiError(429, 'busy'), retry);
    const t = toasts.list.at(-1)!;
    expect(t.kind).toBe('bad');
    expect(t.action?.label).toBe('Retry');
    t.action!.run();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('offers no Retry for other errors', () => {
    reportError(new ApiError(400, 'bad seed'), vi.fn());
    expect(toasts.list.at(-1)).toMatchObject({ text: 'bad seed', action: undefined });
  });

  it('stays silent on abort', () => {
    reportError(new DOMException('aborted', 'AbortError'));
    expect(toasts.list).toHaveLength(0);
  });
});
