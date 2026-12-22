import { getJson } from './client';

export type ServerStatus = 'unknown' | 'ready' | 'loading' | 'draining' | 'unreachable';

export const server = $state<{ status: ServerStatus; model: string | null; upstream: string | null }>({
  status: 'unknown',
  model: null,
  upstream: null,
});

export function statusLabel(status: ServerStatus = server.status, model: string | null = server.model): string {
  switch (status) {
    case 'ready':
      return model ? `Ready · ${model}` : 'Ready';
    case 'loading':
      return 'Loading model…';
    case 'draining':
      return 'Shutting down';
    case 'unreachable':
      return "Can't reach server";
    case 'unknown':
      return 'Connecting…';
  }
}

/** One `/health` probe: 200 → ready; 503 → loading or draining by its body; anything else → unreachable. */
export async function checkHealth(signal?: AbortSignal): Promise<ServerStatus> {
  let res: Response;
  try {
    res = await fetch('/health', { cache: 'no-store', signal });
  } catch {
    return 'unreachable';
  }
  if (res.ok) return 'ready';
  if (res.status !== 503) return 'unreachable';
  const body = (await res.json().catch(() => null)) as { status?: unknown } | null;
  return body?.status === 'draining' ? 'draining' : 'loading';
}

/** Without input for this long, polling stops until the next input: every probe is traffic, which keeps a
 * scale-to-zero deployment's GPU container awake, so a forgotten tab must go quiet. */
export const IDLE_MS = 5 * 60_000;
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus'];

let stopCurrent: (() => void) | null = null;

/**
 * Polls `/health` every 5 s while ready, every 2 s otherwise, and keeps `server` current, while the tab is visible and
 * had input in the last `IDLE_MS`. A hidden or idle tab sends nothing; input or the tab showing again probes at once.
 * `/_studio/info` is read once; `/v1/models` once the server is first ready (retried on later ready polls until it
 * answers). Idempotent; returns a stop function.
 */
export function startHealthPolling(): () => void {
  if (stopCurrent) return stopCurrent;
  let live = true;
  let timer: number | undefined;
  let lastInput = Date.now();
  let waiting = false; // no probe scheduled or in flight: the next input or showing the tab starts one
  getJson<{ upstream?: string }>('/_studio/info')
    .then((info) => (server.upstream = info.upstream ?? null))
    .catch(() => {});
  const tick = async () => {
    timer = undefined;
    if (document.visibilityState !== 'visible' || Date.now() - lastInput >= IDLE_MS) {
      waiting = true;
      return;
    }
    const status = await checkHealth();
    if (!live) return;
    server.status = status;
    if (status === 'ready' && server.model === null) {
      getJson<{ data: { id: string }[] }>('/v1/models')
        .then((m) => (server.model = m.data[0]?.id ?? null))
        .catch(() => {});
    }
    timer = window.setTimeout(tick, status === 'ready' ? 5000 : 2000);
  };
  const wake = () => {
    lastInput = Date.now();
    if (waiting && document.visibilityState === 'visible') {
      waiting = false;
      void tick();
    }
  };
  for (const name of INPUT_EVENTS) window.addEventListener(name, wake, { capture: true, passive: true });
  document.addEventListener('visibilitychange', wake);
  stopCurrent = () => {
    live = false;
    clearTimeout(timer);
    for (const name of INPUT_EVENTS) window.removeEventListener(name, wake, { capture: true });
    document.removeEventListener('visibilitychange', wake);
    stopCurrent = null;
  };
  void tick();
  return stopCurrent;
}
