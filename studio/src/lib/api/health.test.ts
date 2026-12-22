import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkHealth, IDLE_MS, server, startHealthPolling, statusLabel } from './health.svelte';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState'); // back to happy-dom's own ("visible")
});

/** Answers every request as a ready server; returns the number of `/health` probes so far. */
function readyServer(): () => number {
  let probes = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/health') probes++;
      if (url === '/v1/models') return json(200, { object: 'list', data: [{ id: 'zyphra/ZONOS3-Small' }] });
      return json(200, url === '/health' ? { status: 'ok' } : { upstream: 'http://gpu:8000' });
    }),
  );
  return () => probes;
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('checkHealth', () => {
  it.each([
    [json(200, { status: 'ok' }), 'ready'],
    [json(503, { status: 'loading' }), 'loading'],
    [json(503, { status: 'draining' }), 'draining'],
    [json(502, { error: { code: 'upstream_unreachable' } }), 'unreachable'],
    [json(504, { error: { code: 'upstream_timeout' } }), 'unreachable'],
  ])('maps a %#th response', async (res, status) => {
    vi.stubGlobal('fetch', vi.fn(async () => res));
    expect(await checkHealth()).toBe(status);
  });

  it('maps a network failure to unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('failed'))));
    expect(await checkHealth()).toBe('unreachable');
  });
});

describe('statusLabel', () => {
  it('labels each state', () => {
    expect(statusLabel('ready', 'zyphra/ZONOS3-Small')).toBe('Ready · zyphra/ZONOS3-Small');
    expect(statusLabel('loading', null)).toBe('Loading model…');
    expect(statusLabel('draining', null)).toBe('Shutting down');
    expect(statusLabel('unreachable', null)).toBe("Can't reach server");
  });
});

describe('startHealthPolling', () => {
  it('polls every 2 s until ready, then every 5 s, reading the model and upstream once', async () => {
    vi.useFakeTimers();
    let healthy = false;
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url);
        if (url === '/_studio/info') return json(200, { upstream: 'http://gpu:8000', version: '0.1.0' });
        if (url === '/v1/models') return json(200, { object: 'list', data: [{ id: 'zyphra/ZONOS3-Small' }] });
        return healthy ? json(200, { status: 'ok' }) : json(503, { status: 'loading' });
      }),
    );
    const stop = startHealthPolling();
    await vi.advanceTimersByTimeAsync(0);
    expect(server.status).toBe('loading');
    expect(server.upstream).toBe('http://gpu:8000');
    const health = () => calls.filter((u) => u === '/health').length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(health()).toBe(2);
    healthy = true;
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.status).toBe('ready');
    expect(server.model).toBe('zyphra/ZONOS3-Small');
    await vi.advanceTimersByTimeAsync(4000);
    expect(health()).toBe(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(health()).toBe(4);
    expect(calls.filter((u) => u === '/v1/models')).toHaveLength(1);
    stop();
  });

  it('sends nothing while the tab is hidden and probes at once when it shows again', async () => {
    vi.useFakeTimers();
    const probes = readyServer();
    const stop = startHealthPolling();
    await vi.advanceTimersByTimeAsync(0);
    expect(probes()).toBe(1);
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probes()).toBe(1);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(probes()).toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(probes()).toBe(3);
    stop();
  });

  it('goes quiet IDLE_MS after the last input and probes at once on the next one', async () => {
    vi.useFakeTimers();
    const probes = readyServer();
    const stop = startHealthPolling();
    await vi.advanceTimersByTimeAsync(IDLE_MS + 60_000);
    expect(probes()).toBe(IDLE_MS / 5000); // t = 0, 5 s, ..., IDLE_MS - 5 s
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(probes()).toBe(IDLE_MS / 5000);
    window.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(0);
    expect(probes()).toBe(IDLE_MS / 5000 + 1);
    stop();
  });
});
