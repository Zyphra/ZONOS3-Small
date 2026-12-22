import { isAbort } from './api/client';

export type JobKind = 'speech' | 'sound' | 'continue' | 'transcribe' | 'translate' | 'chat' | 'complete' | 'voice';
export type JobState = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface Job {
  id: number;
  kind: JobKind;
  label: string;
  state: JobState;
  queuedAt: number;
  /** `Date.now()` when the job left the queue; null while queued (or cancelled before it ran). */
  startedAt: number | null;
  endedAt: number | null;
  controller: AbortController;
}

export const JOB_LIMIT = 6;
const LINGER_MS = 4000;

class Jobs {
  list = $state<Job[]>([]);

  get busyCount(): number {
    let n = 0;
    for (const j of this.list) if (j.state === 'queued' || j.state === 'running') n++;
    return n;
  }
}

/** Every model request in flight or waiting; finished jobs linger for 4 s. */
export const jobs = new Jobs();

const waiting: { id: number; start: () => void; cancel: () => void }[] = [];
let running = 0;
let nextId = 1;

const find = (id: number) => jobs.list.find((j) => j.id === id);

function finish(id: number, state: JobState) {
  const job = find(id);
  if (!job) return;
  job.state = state;
  job.endedAt = Date.now();
  window.setTimeout(() => {
    const i = jobs.list.findIndex((j) => j.id === id);
    if (i >= 0) jobs.list.splice(i, 1);
  }, LINGER_MS);
}

function pump() {
  while (running < JOB_LIMIT && waiting.length) waiting.shift()!.start();
}

/**
 * Runs `fn` under the global limiter of JOB_LIMIT concurrent requests (the rest wait as "queued"). `fn` gets the
 * job's abort signal; cancelling a queued job rejects with an AbortError without calling `fn`.
 */
export function runJob<T>(kind: JobKind, label: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const id = nextId++;
  const controller = new AbortController();
  jobs.list.push({ id, kind, label, state: 'queued', queuedAt: Date.now(), startedAt: null, endedAt: null, controller });
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      const job = find(id)!;
      job.state = 'running';
      job.startedAt = Date.now();
      Promise.resolve().then(() => fn(controller.signal)).then(
        (value) => {
          finish(id, controller.signal.aborted ? 'cancelled' : 'done');
          resolve(value);
        },
        (err: unknown) => {
          finish(id, controller.signal.aborted || isAbort(err) ? 'cancelled' : 'error');
          reject(err);
        },
      ).finally(() => {
        running--;
        pump();
      });
    };
    const cancel = () => {
      finish(id, 'cancelled');
      reject(new DOMException('The job was cancelled.', 'AbortError'));
    };
    waiting.push({ id, start, cancel });
    pump();
  });
}

export function cancelJob(id: number) {
  const i = waiting.findIndex((w) => w.id === id);
  if (i >= 0) {
    const [w] = waiting.splice(i, 1);
    find(id)?.controller.abort();
    w.cancel();
    return;
  }
  find(id)?.controller.abort();
}

export function cancelAll() {
  for (const j of [...jobs.list]) if (j.state === 'queued' || j.state === 'running') cancelJob(j.id);
}
