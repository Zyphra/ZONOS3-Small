/** Shared helpers for the end-to-end specs: the fake upstream's control routes and the audio fixture. */
import type { APIRequestContext } from '@playwright/test';
import { fileURLToPath } from 'node:url';

export const FAKE = `http://127.0.0.1:${process.env.E2E_FAKE_PORT ?? 8901}`;
export const FIXTURE = fileURLToPath(new URL('../test/fixtures/hello.wav', import.meta.url));

export interface FakeRequest {
  route: string;
  method: string;
  /** JSON body, or multipart fields (files as {filename, type, size}), or the WS session config + input. */
  body: Record<string, unknown>;
  at: number;
}

/** Clears the fake's voices and recorded requests; `voices` pre-registers those names. */
export async function resetFake(request: APIRequestContext, voices: string[] = []): Promise<void> {
  const res = await request.post(`${FAKE}/__fake/reset`, { data: { voices } });
  if (!res.ok()) throw new Error(`fake reset failed: ${res.status()}`);
}

/** Recorded requests, optionally only those to `route`. */
export async function fakeRequests(request: APIRequestContext, route?: string): Promise<FakeRequest[]> {
  const res = await request.get(`${FAKE}/__fake/requests`);
  const all = (await res.json()) as FakeRequest[];
  return route ? all.filter((r) => r.route === route) : all;
}
