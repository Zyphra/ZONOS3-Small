import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelAll, cancelJob, jobs, runJob } from './jobs.svelte';

function deferred() {
  let resolve!: (v: string) => void;
  const promise = new Promise<string>((r) => (resolve = r));
  return { promise, resolve };
}

/** A job body that settles when resolved, or rejects with AbortError when its signal fires. */
function controllable() {
  const d = deferred();
  const fn = vi.fn(
    (signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        d.promise.then(resolve);
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
  );
  return { fn, resolve: d.resolve };
}

/** Drains pending microtasks (job starts and settlements are promise callbacks; no timers involved). */
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

/** Jobs left pending are cancelled by afterEach; keep their rejections from surfacing as unhandled. */
function quiet<T>(p: Promise<T>): Promise<T> {
  p.catch(() => {});
  return p;
}

afterEach(async () => {
  cancelAll();
  await flush();
});

describe('runJob', () => {
  it('queues the 7th job and starts it when a slot frees', async () => {
    const bodies = Array.from({ length: 7 }, controllable);
    const runs = bodies.map((b, i) => quiet(runJob('speech', `Take ${i}`, b.fn)));
    await flush();
    const mine = jobs.list.slice(-7);
    expect(mine.map((j) => j.state)).toEqual([...Array(6).fill('running'), 'queued']);
    expect(bodies[6].fn).not.toHaveBeenCalled();
    expect(jobs.busyCount).toBe(7);
    expect(mine[6].startedAt).toBeNull();

    bodies[0].resolve('a');
    expect(await runs[0]).toBe('a');
    await flush();
    expect(mine[0].state).toBe('done');
    expect(mine[6].state).toBe('running');
    expect(bodies[6].fn).toHaveBeenCalledOnce();
    expect(jobs.busyCount).toBe(6);
  });

  it('cancels a queued job without running it', async () => {
    const bodies = Array.from({ length: 7 }, controllable);
    const runs = bodies.map((b) => quiet(runJob('transcribe', 'x', b.fn)));
    await flush();
    const queued = jobs.list.at(-1)!;
    expect(queued.state).toBe('queued');
    cancelJob(queued.id);
    await expect(runs[6]).rejects.toMatchObject({ name: 'AbortError' });
    expect(queued.state).toBe('cancelled');
    expect(queued.controller.signal.aborted).toBe(true);

    bodies[0].resolve('done');
    await runs[0];
    await flush();
    expect(bodies[6].fn).not.toHaveBeenCalled();
  });

  it('aborts a running job through its signal and marks it cancelled', async () => {
    const body = controllable();
    const run = runJob('chat', 'Ask', body.fn);
    await flush();
    const job = jobs.list.at(-1)!;
    cancelJob(job.id);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(job.state).toBe('cancelled');
  });

  it('marks failures as error and removes finished jobs after 4 s', async () => {
    vi.useFakeTimers();
    try {
      const run = runJob('sound', 'Rain', async () => {
        throw new Error('boom');
      });
      await expect(run).rejects.toThrow('boom');
      const job = jobs.list.at(-1)!;
      expect(job.state).toBe('error');
      await vi.advanceTimersByTimeAsync(3999);
      expect(jobs.list.some((j) => j.id === job.id)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(jobs.list.some((j) => j.id === job.id)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
