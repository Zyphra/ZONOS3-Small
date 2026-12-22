import { ApiError, isAbort } from './api/client';
import { server } from './api/health.svelte';
import { toast } from './toasts.svelte';

/** The user-facing message for an error, per the studio's error table. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Server busy: its queue is full. Try again in a moment.';
    if (err.status === 401) return 'The inference server needs an API key: start the studio server with --api-key-file.';
    if (err.status === 502 && err.code === 'upstream_unreachable')
      return server.upstream ? `Can't reach the inference server at ${server.upstream}.` : "Can't reach the inference server.";
    if (err.status === 504 && err.code === 'upstream_timeout') return 'The inference server did not answer in time.';
    if (err.status === 413) return 'Too large for one request (25 MB limit).';
    if (err.status === 500) return 'The server hit an internal error.';
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Shows `errorMessage(err)` as a 'bad' toast (with Retry on 429 when `retry` is given); aborts stay silent. */
export function reportError(err: unknown, retry?: () => void) {
  if (isAbort(err)) return;
  if (!(err instanceof ApiError)) console.error(err);
  const action = retry && err instanceof ApiError && err.status === 429 ? { label: 'Retry', run: retry } : undefined;
  toast(errorMessage(err), { kind: 'bad', action });
}
